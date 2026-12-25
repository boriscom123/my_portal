// Сообщения автору о деньгах: по одному на событие, без личных данных
// покупателя, а сбой Telegram не теряет новость.
import test from 'node:test';
import assert from 'node:assert/strict';
import { announcePurchases } from '../src/services/shop-notices.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const config = {
  telegram: { botToken: 'token' },
  adminIdentities: [{ provider: 'tg_widget', externalId: '77' }],
  shop: {}
};

function fakeTelegram() {
  const bot = { messages: [], down: false };
  bot.fetchImpl = async (url, options) => {
    if (bot.down) throw new TypeError('fetch failed');
    bot.messages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: { message_id: bot.messages.length } });
  };
  return bot;
}

async function addPurchase(pool, { role = 'user', status = 'paid', isTest = false, paymentId, minute = 0 }) {
  const { rows } = await pool.query(
    "INSERT INTO users (display_name, role) VALUES ('Иван Покупатель', $1) RETURNING id", [role]);
  await pool.query(
    `INSERT INTO purchases (user_id, product_slug, amount, email, payment_id, status, is_test, paid_at)
     VALUES ($1, 'guide', 990, 'ivan@x.ru', $2, $3, $4,
             CASE WHEN $3 = 'paid' THEN timestamptz '2026-12-25 10:00Z' + $5 * interval '1 minute' END)`,
    [rows[0].id, paymentId, status, isTest, minute]);
}

test('о покупке и возврате приходит по одному сообщению', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const bot = fakeTelegram();
    const announce = () => announcePurchases(pool, config, bot.fetchImpl);
    await addPurchase(pool, { paymentId: 'pay-own', role: 'admin' });
    await addPurchase(pool, { paymentId: 'pay-1', minute: 1 });
    await addPurchase(pool, { paymentId: 'pay-wait', status: 'pending' });
    await addPurchase(pool, { paymentId: 'pay-no', status: 'canceled' });

    // Уведомление ЮKassa и возврат покупателя приходят одновременно.
    await Promise.all([announce(), announce()]);
    await announce();
    assert.deepEqual(bot.messages.map((m) => m.text).sort(), [
      '💰 Покупка: guide\n990 ₽ · продажа №1\nПлатёж pay-1',
      '🧪 Пробная покупка: guide\n990 ₽\nПлатёж pay-own'
    ].sort());
    assert.ok(bot.messages.every((m) => m.chat_id === '77'));
    assert.doesNotMatch(JSON.stringify(bot.messages), /Иван|ivan@/);

    await pool.query("UPDATE purchases SET status = 'refunded' WHERE payment_id = 'pay-1'");
    await announce();
    await announce();
    assert.equal(bot.messages.length, 3);
    assert.equal(bot.messages[2].text, '↩️ Возврат: guide\n990 ₽\nПлатёж pay-1');
  });
});

test('Telegram не ответил — сообщение уходит со следующей попытки', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const bot = fakeTelegram();
    await addPurchase(pool, { paymentId: 'pay-1' });
    bot.down = true;
    await assert.rejects(announcePurchases(pool, config, bot.fetchImpl));
    bot.down = false;
    assert.equal(await announcePurchases(pool, config, bot.fetchImpl), 1);
    assert.equal(bot.messages.length, 1);
  });
});

test('бот не настроен — покупки это не касается', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    assert.equal(await announcePurchases(pool, { telegram: {}, adminIdentities: [] }), 0);
  });
});
