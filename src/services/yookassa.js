// Разговор с ЮKassa: создать платёж и узнать его состояние.
//
// Задача — держать в одном месте адрес, вход и форму запроса. Решений о доступе
// здесь нет, они в src/services/shop.js.
// Вызывается из src/services/shop.js.
import { PublicError } from '../middleware/errors.js';

const API = 'https://api.yookassa.ru/v3';
const TIMEOUT_MS = 15_000;

/** Подключена ли оплата. Без ключей портал работает, кнопки покупки нет. */
export function paymentsReady(config) {
  return Boolean(config.yookassa?.shopId && config.yookassa?.secretKey);
}

async function call(config, fetchImpl, path, options = {}) {
  const { shopId, secretKey } = config.yookassa;
  let response;
  try {
    response = await fetchImpl(`${API}${path}`, {
      ...options,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Basic ${Buffer.from(`${shopId}:${secretKey}`).toString('base64')}`,
        'Content-Type': 'application/json',
        ...options.headers
      }
    });
  } catch (error) {
    console.error('ЮKassa не ответила:', error.message);
    throw new PublicError('Сервис оплаты не отвечает, попробуйте через минуту', 502);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Причина — в журнал, покупателю она ничего не скажет.
    console.error(`ЮKassa отказала (${response.status}):`, body.code, body.description, body.parameter);
    throw new PublicError('Сервис оплаты отказал, попробуйте позже', 502);
  }
  return body;
}

/** Создаёт платёж. В ответе — адрес, куда отправить покупателя. */
export function createPayment(config, purchase, product, fetchImpl = fetch) {
  const amount = { value: purchase.amount, currency: purchase.currency };
  return call(config, fetchImpl, '/payments', {
    method: 'POST',
    headers: { 'Idempotence-Key': purchase.id },
    body: JSON.stringify({
      amount,
      capture: true,
      confirmation: {
        type: 'redirect',
        return_url: `${config.publicBaseUrl}/shop/${product.slug}?purchase=${purchase.id}`
      },
      // Ограничение ЮKassa — 128 знаков.
      description: product.title.slice(0, 128),
      metadata: { purchase_id: purchase.id },
      // Чек по 54-ФЗ: ЮKassa сама отправит его на почту покупателя.
      receipt: {
        customer: { email: purchase.email },
        items: [
          {
            description: product.title.slice(0, 128),
            quantity: '1.000',
            amount,
            vat_code: config.yookassa.vatCode,
            // Материал открывается сразу после оплаты — это полный расчёт.
            payment_mode: 'full_payment',
            payment_subject: config.yookassa.paymentSubject,
            measure: 'piece'
          }
        ]
      }
    })
  });
}

/** Состояние платежа из первых рук. */
export function fetchPayment(config, paymentId, fetchImpl = fetch) {
  return call(config, fetchImpl, `/payments/${encodeURIComponent(paymentId)}`);
}
