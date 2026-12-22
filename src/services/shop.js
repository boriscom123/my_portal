// Витрина: товары, покупки и право открыть материал.
//
// Товар — каталог на диске, а не строка в базе: платные тексты не должны
// попасть в открытый репозиторий, а править их удобнее файлом.
// Вызывается из src/routes/shop.js.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PublicError } from '../middleware/errors.js';
import { createPayment, fetchPayment, paymentsReady } from './yookassa.js';

export const PRODUCT_STATES = ['hidden', 'soon', 'on_sale'];
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** Читает карточку товара с диска. Сломанная карточка — «нет такого товара». */
async function readProduct(config, slug) {
  if (!config.shop?.dir || !SLUG.test(slug)) return null;
  try {
    const raw = JSON.parse(await readFile(path.join(config.shop.dir, slug, 'product.json'), 'utf8'));
    const price = Number(raw.price);
    if (!raw.title || !Number.isFinite(price) || price < 0) {
      throw new Error('нужны название и цена');
    }
    return {
      slug,
      title: String(raw.title),
      summary: String(raw.summary ?? ''),
      price,
      includes: raw.includes ?? [],
      requirements: raw.requirements ?? [],
      files: raw.files ?? [],
      order: Number(raw.order ?? 100)
    };
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Товар ${slug} не читается:`, error.message);
    return null;
  }
}

async function readStates(pool) {
  const { rows } = await pool.query('SELECT slug, status FROM product_states');
  return new Map(rows.map((row) => [row.slug, row.status]));
}

/** Товары витрины. Скрытые отдаются только автору. */
export async function listProducts(pool, config, { includeHidden = false } = {}) {
  if (!config.shop?.dir) return [];
  const names = await readdir(config.shop.dir).catch(() => []);
  const states = await readStates(pool);
  const products = (await Promise.all(names.map((name) => readProduct(config, name))))
    .filter(Boolean)
    .map((product) => ({ ...product, status: states.get(product.slug) ?? 'hidden' }))
    .filter((product) => includeHidden || product.status !== 'hidden');
  return products.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export async function getProduct(pool, config, slug, { includeHidden = false } = {}) {
  const product = await readProduct(config, slug);
  if (!product) return null;
  const { rows } = await pool.query('SELECT status FROM product_states WHERE slug = $1', [slug]);
  const status = rows[0]?.status ?? 'hidden';
  return status === 'hidden' && !includeHidden ? null : { ...product, status };
}

/** Все ли реквизиты продавца заполнены: без них продавать нельзя. */
export function sellerReady(config) {
  const seller = config.shop?.seller ?? {};
  return ['name', 'inn', 'ogrnip', 'phone', 'email', 'address'].every((key) => seller[key]);
}

/**
 * Пересчитывает, открыта ли витрина посетителям. Ответ лежит в конфиге этого
 * приложения: пункт меню рисует общая обвязка страниц, а базы у неё нет.
 */
export async function refreshShopOpen(pool, config) {
  if (!config.shop?.dir) return;
  config.shop.open = (await listProducts(pool, config)).length > 0;
}

/** Меняет состояние товара. Продажу без реквизитов и рабочей оплаты не включает. */
export async function setProductState(pool, config, slug, status) {
  if (!PRODUCT_STATES.includes(status)) throw new PublicError('Неизвестное состояние', 400);
  const product = await getProduct(pool, config, slug, { includeHidden: true });
  if (!product) throw new PublicError('Товар не найден', 404);
  if (status !== 'hidden' && product.price > 0 && !sellerReady(config)) {
    throw new PublicError('Сначала заполните реквизиты продавца в настройках сервера', 409);
  }
  if (status === 'on_sale' && product.price > 0 && !(paymentsReady(config) && config.yookassa.live)) {
    throw new PublicError('Продажу можно открыть только с рабочими ключами ЮKassa', 409);
  }
  await pool.query(
    `INSERT INTO product_states (slug, status) VALUES ($1, $2)
     ON CONFLICT (slug) DO UPDATE SET status = EXCLUDED.status, updated_at = now()`,
    [slug, status]
  );
  await refreshShopOpen(pool, config);
}

/** Может ли человек открыть материал. */
export async function hasAccess(pool, product, user) {
  if (user?.role === 'admin' || product.price === 0) return true;
  if (!user) return false;
  // Тестовая оплата доступа не даёт: денег в ней не было.
  const { rows } = await pool.query(
    `SELECT 1 FROM purchases
      WHERE user_id = $1 AND product_slug = $2 AND status = 'paid' AND NOT is_test LIMIT 1`,
    [user.id, product.slug]
  );
  return rows.length > 0;
}

/** Можно ли сейчас нажать «Купить». Автор пробует покупку до открытия продаж. */
export function canBuy(config, product, user) {
  if (product.price === 0 || !paymentsReady(config)) return false;
  if (user?.role === 'admin') return true;
  return product.status === 'on_sale' && config.yookassa.live;
}

/** Начинает покупку и возвращает адрес страницы оплаты. */
export async function startPurchase(pool, config, { product, user, email, agreed }, fetchImpl) {
  if (!canBuy(config, product, user)) throw new PublicError('Продажа пока не открыта', 409);
  if (user.role !== 'admin' && (await hasAccess(pool, product, user))) {
    throw new PublicError('Этот материал у вас уже есть — обновите страницу', 409);
  }
  const address = String(email ?? '').trim();
  if (address.length > 254 || !EMAIL.test(address)) {
    throw new PublicError('Проверьте адрес почты: на него придёт чек', 400);
  }
  if (agreed !== true) throw new PublicError('Нужно принять условия оферты', 400);

  const { rows } = await pool.query(
    `INSERT INTO purchases (user_id, product_slug, amount, email)
     VALUES ($1, $2, $3, $4) RETURNING id, amount, currency, email`,
    [user.id, product.slug, product.price.toFixed(2), address]
  );
  const payment = await createPayment(config, rows[0], product, fetchImpl);
  await pool.query('UPDATE purchases SET payment_id = $2, is_test = $3 WHERE id = $1', [
    rows[0].id,
    payment.id,
    payment.test === true
  ]);
  const url = payment.confirmation?.confirmation_url;
  if (!url) throw new PublicError('Сервис оплаты не дал ссылку, попробуйте ещё раз', 502);
  return url;
}

/**
 * Сверяет покупку с ЮKassa и записывает итог.
 * Состояние берётся запросом к ЮKassa, а не из уведомления: адрес приёмника
 * открыт, и прислать туда «оплачено» может кто угодно.
 */
async function settle(pool, config, purchase, fetchImpl) {
  const payment = await fetchPayment(config, purchase.payment_id, fetchImpl);
  const sameDeal =
    payment.id === purchase.payment_id &&
    payment.metadata?.purchase_id === purchase.id &&
    Number(payment.amount?.value) === Number(purchase.amount) &&
    payment.amount?.currency === purchase.currency;
  if (!sameDeal) {
    console.error(`Платёж ${purchase.payment_id} не сходится с покупкой ${purchase.id}`);
    return purchase.status;
  }
  let status = purchase.status;
  if (payment.status === 'canceled') status = 'canceled';
  if (payment.status === 'succeeded') {
    const refunded = Number(payment.refunded_amount?.value ?? 0);
    status = refunded >= Number(purchase.amount) ? 'refunded' : 'paid';
  }
  await pool.query(
    `UPDATE purchases SET status = $2, is_test = $3,
            paid_at = CASE WHEN $2 = 'paid' THEN COALESCE(paid_at, now()) ELSE paid_at END
      WHERE id = $1`,
    [purchase.id, status, payment.test === true]
  );
  return status;
}

/** Покупатель вернулся с оплаты: проверяем сразу, не дожидаясь уведомления. */
export async function checkPurchase(pool, config, { purchaseId, slug, user }, fetchImpl) {
  if (!user || !UUID.test(String(purchaseId)) || !paymentsReady(config)) return null;
  const { rows } = await pool.query(
    'SELECT * FROM purchases WHERE id = $1 AND user_id = $2 AND product_slug = $3',
    [purchaseId, user.id, slug]
  );
  if (!rows.length || !rows[0].payment_id) return null;
  if (rows[0].status !== 'pending') return rows[0].status;
  return settle(pool, config, rows[0], fetchImpl);
}

/** Уведомление ЮKassa: повод перечитать платёж, и только. */
export async function handleNotification(pool, config, body, fetchImpl) {
  if (!paymentsReady(config)) return;
  // У возврата номер платежа лежит отдельным полем, у платежа это его id.
  const paymentId = body?.object?.payment_id ?? body?.object?.id;
  if (typeof paymentId !== 'string') return;
  const { rows } = await pool.query('SELECT * FROM purchases WHERE payment_id = $1', [paymentId]);
  if (rows.length) await settle(pool, config, rows[0], fetchImpl);
}

/** Текст материала — готовая разметка, её пишет автор. */
export function readContent(config, product) {
  return readFile(path.join(config.shop.dir, product.slug, 'content.html'), 'utf8');
}

/** Путь к файлу товара. Только из списка карточки: имя приходит из адреса. */
export function productFile(config, product, name) {
  const file = product.files.find((item) => item.name === name);
  if (!file || path.basename(file.name) !== file.name) return null;
  return path.join(config.shop.dir, product.slug, 'files', file.name);
}
