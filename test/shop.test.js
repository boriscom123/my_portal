// Витрина: кто что видит, кому открыт материал и когда деньги считаются деньгами.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, finalize } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { signSession } from '../src/lib/jwt.js';
import { withServer } from './helpers/http.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const SECRET = 'x'.repeat(32);
const SELLER = { name: 'ИП Тестовый', inn: '1', ogrnip: '2', phone: '3', email: 's@x.ru', address: 'Город' };

function makeConfig(dir, { live = true, seller = SELLER } = {}) {
  const config = loadConfig({
    PUBLIC_BASE_URL: 'https://portal.example', DB_HOST: 'x', DB_NAME: 'x', DB_USER: 'x', DB_PASS: 'x',
    JWT_SECRET: SECRET, TOKEN_ENCRYPTION_KEY: 'a'.repeat(64), REDIS_URL: 'redis://redis:6379',
    SHOP_DIR: dir, YOOKASSA_SHOP_ID: 'shop', YOOKASSA_SECRET_KEY: 'key', YOOKASSA_LIVE: live ? '1' : ''
  });
  config.shop.seller = seller;
  config.telegram.botToken = 'token';
  config.adminIdentities = [{ provider: 'tg_widget', externalId: '77' }];
  return config;
}

/** Поддельная ЮKassa: помнит платежи, а их состояние меняет тест. */
function fakeKassa({ testMode = false } = {}) {
  const payments = new Map();
  const requests = [];
  const messages = [];
  const fetchImpl = async (url, options = {}) => {
    if (url.includes('/sendMessage')) {
      messages.push(JSON.parse(options.body).text);
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      requests.push({ body, headers: options.headers });
      const id = `pay-${payments.size + 1}`;
      payments.set(id, {
        id, status: 'pending', test: testMode, amount: body.amount, metadata: body.metadata,
        confirmation: { confirmation_url: `https://kassa.example/${id}` }
      });
      return Response.json(payments.get(id));
    }
    return Response.json(payments.get(decodeURIComponent(url.split('/').pop())));
  };
  return { payments, requests, messages, fetchImpl };
}

async function withShop(options, run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'shop-'));
  const put = async (slug, price, files = [{ name: 'kit.txt', title: 'Комплект' }]) => {
    await mkdir(path.join(dir, slug, 'files'), { recursive: true });
    await writeFile(path.join(dir, slug, 'product.json'), JSON.stringify({
      title: `Товар ${slug}`, summary: 'О чём', price, files
    }));
    await writeFile(path.join(dir, slug, 'content.html'), 
      '<p>СЕКРЕТНЫЙ ТЕКСТ</p><h2>Шаг 1. Начало</h2><!--kit--><h2>Шаг 2. Середина</h2><h2>Конец</h2>');
    await writeFile(path.join(dir, slug, 'files', 'kit.txt'), 'файл');
  };
  await put('guide', 990);
  await put('checklist', 0);
  await put('plain', 390, []);
  try {
    await withTestDb(async (pool) => {
      const kassa = fakeKassa(options);
      const config = makeConfig(dir, options);
      const person = async (role) => {
        const { rows } = await pool.query(
          'INSERT INTO users (display_name, role) VALUES ($1, $1) RETURNING id', [role]);
        return `portal_session=${signSession({ userId: Number(rows[0].id), role }, SECRET)}`;
      };
      const admin = await person('admin');
      const buyer = await person('user');
      const app = finalize(createApp({ config, pool, fetchImpl: kassa.fetchImpl }));
      await withServer(app, async (base) => {
        const get = (url, cookie = '') => fetch(base + url, { headers: { Cookie: cookie, Accept: 'text/html' } });
        const post = (url, body, cookie = '') => fetch(base + url, {
          method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        const state = (slug, status) => post(`/api/shop/${slug}/state`, { status }, admin);
        const buy = (cookie, extra = {}) =>
          post('/api/shop/guide/buy', { email: 'b@x.ru', agreed: true, ...extra }, cookie);
        const notice = (id) => post('/api/shop/yookassa', { event: 'payment.succeeded', object: { id, status: 'succeeded' } });
        await run({ pool, kassa, get, post, state, buy, notice, admin, buyer, person });
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('пока витрина закрыта, посетитель о ней не знает', skipWithoutDb, async () => {
  await withShop({}, async ({ get, post, buyer, admin }) => {
    for (const url of ['/shop', '/shop/guide', '/shop/guide/read', '/shop/checklist/read', '/offer']) {
      assert.equal((await get(url)).status, 404, url);
      assert.equal((await get(url, buyer)).status, 404, url);
      assert.equal((await get(url, admin)).status, 200, url);
    }
    assert.doesNotMatch(await (await get('/')).text(), /href="\/shop"/);
    assert.equal((await post('/api/shop/guide/state', { status: 'soon' }, buyer)).status, 403);
  });
});

test('«скоро»: страница видна, а купить и прочитать нельзя', skipWithoutDb, async () => {
  await withShop({}, async ({ get, state, buy, buyer, kassa }) => {
    assert.equal((await state('guide', 'soon')).status, 200);
    const page = await (await get('/shop/guide', buyer)).text();
    assert.match(page, /Оплата скоро откроется/);
    assert.doesNotMatch(page, /СЕКРЕТНЫЙ/);
    assert.match(await (await get('/')).text(), /href="\/shop"/);
    assert.match(await (await get('/offer')).text(), /ИП Тестовый/);
    assert.equal((await get('/shop/guide/read', buyer)).status, 403);
    assert.equal((await buy(buyer)).status, 409);
    assert.equal(kassa.requests.length, 0);
  });
});

test('покупка: доступ открывает только подтверждённая ЮKassa оплата', skipWithoutDb, async () => {
  await withShop({}, async ({ get, post, state, buy, notice, buyer, person, kassa, pool }) => {
    assert.equal((await state('guide', 'on_sale')).status, 200);
    assert.equal((await buy('')).status, 401);
    assert.equal((await buy(buyer, { agreed: false })).status, 400);
    assert.equal((await buy(buyer, { email: 'не почта' })).status, 400);
    const answer = await (await buy(buyer)).json();
    assert.equal(answer.url, 'https://kassa.example/pay-1');
    const sent = kassa.requests[0];
    assert.deepEqual(sent.body.amount, { value: '990.00', currency: 'RUB' });
    assert.equal(sent.body.receipt.customer.email, 'b@x.ru');
    assert.equal(sent.headers['Idempotence-Key'], sent.body.metadata.purchase_id);

    // Поддельное «оплачено»: у самой ЮKassa платёж ещё ждёт.
    assert.equal((await notice('pay-1')).status, 200);
    assert.equal((await get('/shop/guide/read', buyer)).status, 403);

    kassa.payments.get('pay-1').status = 'succeeded';
    // Чужая сумма доступа не открывает.
    kassa.payments.get('pay-1').amount = { value: '1.00', currency: 'RUB' };
    await notice('pay-1');
    assert.equal((await get('/shop/guide/read', buyer)).status, 403);

    kassa.payments.get('pay-1').amount = { value: '990.00', currency: 'RUB' };
    await notice('pay-1');
    assert.match(await (await get('/shop/guide/read', buyer)).text(), /СЕКРЕТНЫЙ ТЕКСТ/);
    // Комплект отдаётся только по личной команде, прямой ссылки нет.
    assert.equal((await get('/shop/guide/file/kit.txt', buyer)).status, 404);
    const { command } = await (await post('/api/shop/guide/kit', {}, buyer)).json();
    const kitPath = /portal\.example(\/kit\/[^']+)' \| tar xz$/.exec(command)[1];
    assert.equal(await (await get(kitPath)).text(), 'файл');
    assert.equal((await get(`${kitPath}x`)).status, 403);
    assert.equal((await buy(buyer)).status, 409, 'вторая покупка не нужна');
    const stranger = await person('user');
    assert.equal((await get('/shop/guide/read', stranger)).status, 403);
    assert.equal((await post('/api/shop/guide/kit', {}, stranger)).status, 403);
    assert.doesNotMatch(await (await get('/materials', stranger)).text(), /Товар guide/);
    assert.match(await (await get('/materials', buyer)).text(), /Товар guide/);

    // Купленное остаётся и после снятия с витрины.
    await state('guide', 'hidden');
    assert.equal((await get('/shop/guide/read', buyer)).status, 200);
    assert.equal((await get('/shop/guide', stranger)).status, 404);

    // Полный возврат закрывает доступ.
    kassa.payments.get('pay-1').refunded_amount = { value: '990.00', currency: 'RUB' };
    await notice('pay-1');
    assert.equal((await get('/shop/guide/read', buyer)).status, 404);
    assert.equal((await get(kitPath)).status, 403, 'команда после возврата не работает');
    const { rows } = await pool.query('SELECT status FROM purchases');
    assert.deepEqual(rows.map((r) => r.status), ['refunded']);
  });
});

test('об оплате и возврате автор узнаёт сразу', skipWithoutDb, async () => {
  await withShop({}, async ({ state, buy, notice, buyer, kassa }) => {
    const wait = async (count) => {
      for (let i = 0; i < 100 && kassa.messages.length < count; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(kassa.messages.length, count);
    };
    await state('guide', 'on_sale');
    await buy(buyer);
    kassa.payments.get('pay-1').status = 'succeeded';
    await notice('pay-1');
    await wait(1);
    assert.match(kassa.messages[0], /Покупка: Товар guide/);
    kassa.payments.get('pay-1').refunded_amount = { value: '990.00', currency: 'RUB' };
    await notice('pay-1');
    await wait(2);
    assert.match(kassa.messages[1], /Возврат: Товар guide/);
  });
});

test('возврат со страницы оплаты открывает материал без уведомления', skipWithoutDb, async () => {
  await withShop({}, async ({ get, state, buy, buyer, person, kassa }) => {
    await state('guide', 'on_sale');
    await buy(buyer);
    kassa.payments.get('pay-1').status = 'succeeded';
    const url = `/shop/guide?purchase=${kassa.requests[0].body.metadata.purchase_id}`;
    assert.doesNotMatch(await (await get(url, await person('user'))).text(), /Оплата прошла/);
    assert.match(await (await get(url, buyer)).text(), /Оплата прошла[\s\S]*СЕКРЕТНЫЙ ТЕКСТ/);
  });
});

test('тестовые ключи и пустые реквизиты продажу не открывают', skipWithoutDb, async () => {
  await withShop({ live: false, testMode: true }, async ({ state, buy, admin, buyer, get, kassa }) => {
    assert.equal((await state('guide', 'on_sale')).status, 409);
    // Автор проходит покупку целиком до открытия.
    assert.equal((await buy(admin)).status, 200);
    kassa.payments.get('pay-1').status = 'succeeded';
    const id = kassa.requests[0].body.metadata.purchase_id;
    assert.match(await (await get(`/shop/guide?purchase=${id}`, admin)).text(), /Оплата прошла/);
    assert.equal((await get('/shop/guide', buyer)).status, 404);
  });
  await withShop({ seller: {} }, async ({ state }) => {
    assert.equal((await state('guide', 'soon')).status, 409);
  });
});

test('товару без комплекта не обещаем установку на сервер', skipWithoutDb, async () => {
  await withShop({}, async ({ state, get }) => {
    await state('guide', 'on_sale');
    await state('plain', 'on_sale');
    assert.match(await (await get('/shop/guide')).text(), /комплект ставится на ваш сервер/);
    assert.doesNotMatch(await (await get('/shop/plain')).text(), /комплект/i);
  });
});

test('бесплатный материал открыт без входа', skipWithoutDb, async () => {
  await withShop({ seller: {}, live: false }, async ({ state, get }) => {
    assert.equal((await state('checklist', 'on_sale')).status, 200);
    assert.match(await (await get('/shop/checklist/read')).text(), /СЕКРЕТНЫЙ ТЕКСТ/);
    assert.equal((await get('/shop/guide')).status, 404);
  });
});

test('отметки шагов сохраняются, и материал продолжается с нужного места', skipWithoutDb, async () => {
  await withShop({}, async ({ get, post, admin, buyer }) => {
    const step = (number, done, cookie = admin) => post('/api/shop/guide/step', { step: number, done }, cookie);
    const page = async () => (await get('/shop/guide/read', admin)).text();
    assert.doesNotMatch(await page(), /Продолжить/);
    assert.equal((await step(1, true)).status, 200);
    assert.equal((await step(1, true)).status, 200, 'повтор не мешает');
    assert.equal((await step(9, true)).status, 404);
    assert.equal((await step(1, true, buyer)).status, 404, 'чужой скрытый товар');
    assert.match(await page(), /href="#step-2">Продолжить: шаг 2\. Середина/);
    assert.match(await page(), /id="step-1"[\s\S]*data-kit="guide"[\s\S]*data-step="1"[^>]*checked/);
    assert.match(await (await get('/materials', admin)).text(), /Сделано шагов: 1 из 2/);
    await step(1, false);
    assert.doesNotMatch(await page(), /Продолжить/);
  });
});
