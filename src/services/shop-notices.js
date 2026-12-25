// Сообщения автору о покупках и возвратах в личку от бота портала.
//
// Что сообщить, помнит сама покупка (notified_status), а не очередь: воркер
// занят расшифровкой по полчаса, и новость о деньгах ждала бы её конца.
// Вызывается из src/routes/shop.js сразу после оплаты и из src/server.js
// по таймеру — так уходит то, что Telegram не принял с первого раза.
import { adminChatId, tellAdmin } from './agent-bot.js';
import { getProduct } from './shop.js';

const TIMEOUT_MS = 10_000;

function noticeText(purchase, title) {
  const amount = `${Number(purchase.amount).toLocaleString('ru-RU')} ₽`;
  const own = purchase.is_test || purchase.buyer_role === 'admin';
  const lines =
    purchase.status === 'refunded'
      ? [`↩️ Возврат: ${title}`, amount]
      : own
        ? [`🧪 Пробная покупка: ${title}`, amount]
        : [`💰 Покупка: ${title}`, `${amount} · продажа №${purchase.number}`];
  return [...lines, `Платёж ${purchase.payment_id}`].join('\n');
}

/** Пишет автору обо всём, о чём ещё не писали. Возвращает число сообщений. */
export async function announcePurchases(pool, config, fetchImpl = fetch) {
  if (!config.telegram?.botToken || !adminChatId(config)) return 0;
  const send = (url, options) =>
    fetchImpl(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  let sent = 0;
  for (;;) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Строка занята до конца отправки: второй вызов её пропустит и не
      // пришлёт повтор. Отметка ставится только после ответа Telegram.
      const { rows } = await client.query(
        `SELECT p.*, u.role AS buyer_role,
                (SELECT count(*) FROM purchases s LEFT JOIN users b ON b.id = s.user_id
                  WHERE s.paid_at <= p.paid_at AND NOT s.is_test
                    AND b.role IS DISTINCT FROM 'admin') AS number
           FROM purchases p LEFT JOIN users u ON u.id = p.user_id
          WHERE p.status IN ('paid', 'refunded') AND p.notified_status IS DISTINCT FROM p.status
          ORDER BY p.paid_at
          LIMIT 1 FOR UPDATE OF p SKIP LOCKED`
      );
      if (!rows.length) {
        await client.query('COMMIT');
        return sent;
      }
      const product = await getProduct(client, config, rows[0].product_slug, { includeHidden: true });
      await tellAdmin(config, noticeText(rows[0], product?.title ?? rows[0].product_slug), send);
      await client.query('UPDATE purchases SET notified_status = status WHERE id = $1', [rows[0].id]);
      await client.query('COMMIT');
      sent += 1;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

/** То же, но сбой только в журнал: покупателя он не касается. */
export function announceQuietly(pool, config, fetchImpl) {
  return announcePurchases(pool, config, fetchImpl).catch((error) =>
    console.error('Сообщение о покупке не ушло:', error.message)
  );
}
