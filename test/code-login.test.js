// Вход через Яндекс и VK: проверка возврата, профиль, права автора и обратный путь.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp, finalize } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { signSession } from '../src/lib/jwt.js';
import { safePath } from '../src/lib/return-path.js';
import { withServer } from './helpers/http.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const SECRET = 'x'.repeat(32);
const env = {
  PUBLIC_BASE_URL: 'https://portal.example', DB_HOST: 'x', DB_NAME: 'x', DB_USER: 'x', DB_PASS: 'x',
  JWT_SECRET: SECRET, TOKEN_ENCRYPTION_KEY: 'a'.repeat(64), REDIS_URL: 'redis://redis:6379',
  YANDEX_CLIENT_ID: 'ya', YANDEX_CLIENT_SECRET: 'ya-secret', VK_CLIENT_ID: '77',
  ADMIN_IDENTITIES: 'google:42'
};

const answers = {
  'https://oauth.yandex.ru/token': { access_token: 'T' },
  'https://login.yandex.ru/info?format=json': {
    id: '1001', login: 'anna', real_name: 'Анна Я', default_avatar_id: '9/a', is_avatar_empty: false
  },
  'https://id.vk.com/oauth2/auth': { access_token: 'T' },
  'https://id.vk.com/oauth2/user_info': { user: { user_id: 2002, first_name: 'Вера', last_name: 'К', avatar: 'https://a/b' } }
};

async function withLogin(run, replies = answers) {
  await withTestDb(async (pool) => {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
      calls.push({ url: String(url), body: Object.fromEntries(options.body ?? []), headers: options.headers });
      return Response.json(replies[url]);
    };
    const app = finalize(createApp({ config: loadConfig(env), pool, fetchImpl }));
    await withServer(app, async (base) => {
      const get = (url, cookie = '', headers = {}) =>
        fetch(base + url, { redirect: 'manual', headers: { Cookie: cookie, Accept: 'text/html', ...headers } });
      const post = (url, cookie) => fetch(base + url, { method: 'POST', redirect: 'manual', headers: { Cookie: cookie } });
      const cookiesOf = (res) => res.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
      /** Весь путь: кнопка, экран согласия, возврат. */
      const login = async (name, { cookie = '', query = '', answer = '' } = {}) => {
        const start = await get(`/api/auth/${name}`, cookie);
        const consent = new URL(start.headers.get('location'));
        const back = `/api/auth/${name}/callback?code=C&device_id=D&state=${consent.searchParams.get('state')}${query}`;
        const flow = cookiesOf(start);
        let done = await get(back, `${cookie}; ${flow}`);
        const asked = done.headers.get('location') === '/login/new';
        const waiting = cookiesOf(done);
        // Незнакомого спрашивают; answer — какую кнопку он нажал.
        if (asked && answer !== null) done = await post(`/api/auth/new${answer}`, `${cookie}; ${waiting}`);
        return { consent, back, flow, done, asked, waiting };
      };
      await run({ pool, calls, get, post, login, cookiesOf });
    });
  });
}

test('Яндекс и VK заводят человека с именем и аватаром', skipWithoutDb, async () => {
  await withLogin(async ({ pool, calls, login, cookiesOf }) => {
    const yandex = await login('yandex');
    assert.equal(yandex.consent.searchParams.get('redirect_uri'), 'https://portal.example/api/auth/yandex/callback');
    assert.equal(yandex.done.status, 303);
    assert.match(cookiesOf(yandex.done), /portal_session=ey/);
    assert.equal(calls[0].body.client_secret, 'ya-secret');
    assert.equal(calls[1].headers.Authorization, 'OAuth T');

    calls.length = 0;
    const vk = await login('vk');
    const sent = calls[0].body;
    assert.equal(sent.device_id, 'D');
    assert.equal(sent.client_secret, undefined);
    assert.equal(
      createHash('sha256').update(sent.code_verifier).digest('base64url'),
      vk.consent.searchParams.get('code_challenge')
    );
    const { rows } = await pool.query(
      `SELECT provider, external_id, display_name, avatar_url FROM identities JOIN users u ON u.id = user_id ORDER BY 1`);
    assert.deepEqual(rows, [
      { provider: 'vk', external_id: '2002', display_name: 'Вера К', avatar_url: 'https://a/b' },
      { provider: 'yandex', external_id: '1001', display_name: 'Анна Я',
        avatar_url: 'https://avatars.yandex.net/get-yapic/9/a/islands-200' }
    ]);
  });
});

test('чужой, повторный и отменённый возврат не впускают', skipWithoutDb, async () => {
  await withLogin(async ({ get, login, calls }) => {
    const { back, flow } = await login('vk');
    calls.length = 0;
    assert.equal((await get(back)).status, 400, 'без куки начала входа');
    assert.equal((await get(back.replace('state=', 'state=x'), flow)).status, 400);
    assert.equal((await get(back.replace('/vk/', '/yandex/'), flow)).status, 400);
    const refused = await get('/api/auth/vk/callback?error=access_denied', flow);
    assert.equal(refused.headers.get('location'), '/login');
    assert.equal(calls.length, 0);
  });
  // VK отказывает с кодом 200.
  await withLogin(async ({ login }) => assert.equal((await login('vk')).done.status, 401),
    { 'https://id.vk.com/oauth2/auth': { error: 'invalid_grant' } });
});

test('автор, вошедший вторым способом, остаётся автором', skipWithoutDb, async () => {
  await withLogin(async ({ pool, login }) => {
    const { rows } = await pool.query("INSERT INTO users (display_name, role) VALUES ('А', 'admin') RETURNING id");
    await pool.query("INSERT INTO identities (user_id, provider, external_id) VALUES ($1, 'google', '42')", [rows[0].id]);
    await login('yandex', { cookie: `portal_session=${signSession({ userId: Number(rows[0].id), role: 'admin' }, SECRET)}` });
    await login('yandex');
    const people = await pool.query('SELECT role FROM users');
    assert.deepEqual(people.rows, [{ role: 'admin' }], 'один человек, права на месте');
  });
});

test('после входа человек возвращается на свою страницу, но не на чужой сайт', skipWithoutDb, async () => {
  for (const bad of ['//evil.ru', 'https://evil.ru', '/\\evil.ru', '/login', '/api/auth/logout', '/a b', '/a\r\nX: 1']) {
    assert.equal(safePath(bad), null, bad);
  }
  await withLogin(async ({ get, login, cookiesOf }) => {
    const page = await get('/login?next=/shop/guide');
    const html = await page.text();
    assert.match(html, /\/api\/auth\/yandex"/);
    assert.match(html, /\/api\/auth\/vk"/);
    assert.equal((await login('vk', { cookie: cookiesOf(page) })).done.headers.get('location'), '/shop/guide');
    const fromLesson = await get('/login', '', { Referer: 'https://portal.example/lessons/one' });
    assert.equal((await login('vk', { cookie: cookiesOf(fromLesson) })).done.headers.get('location'), '/lessons/one');
    assert.equal(cookiesOf(await get('/login', '', { Referer: 'https://evil.ru/x' })), '');
    assert.equal((await login('vk')).done.headers.get('location'), '/');
  });
});

test('незнакомый способ сначала спрашивает и сам аккаунтов не заводит', skipWithoutDb, async () => {
  await withLogin(async ({ pool, get, post, login, cookiesOf }) => {
    const people = async () => (await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
    const first = await login('yandex', { answer: null });
    assert.ok(first.asked);
    assert.doesNotMatch(first.waiting, /portal_session=ey/);
    assert.equal(await people(), 0);
    assert.match(await (await get('/login/new', first.waiting)).text(), /Вы здесь впервые[\s\S]*Анна Я/);
    assert.equal((await get('/login/new')).headers.get('location'), '/login');
    assert.equal((await post('/api/auth/new', '')).headers.get('location'), '/login');
    assert.equal(await people(), 0);

    // Прежний аккаунт — через VK, новый способ — Яндекс.
    await login('vk');
    // Не сказал «уже есть» — чужой незаконченный вход к нему не цепляется.
    await login('vk', { cookie: first.waiting });
    const links = async () => (await pool.query('SELECT provider FROM identities ORDER BY 1')).rows.map((r) => r.provider);
    assert.deepEqual(await links(), ['vk']);

    const existing = await post('/api/auth/new/existing', first.waiting);
    assert.equal(existing.headers.get('location'), '/login');
    const attach = cookiesOf(existing);
    assert.match(await (await get('/login', attach)).text(), /Яндекс\s+\(Анна Я\) привяжется/);
    const { done } = await login('vk', { cookie: attach });
    assert.deepEqual(await links(), ['vk', 'yandex']);
    assert.equal(await people(), 1, 'лишнего аккаунта нет');
    assert.equal((await login('yandex')).asked, false, 'дальше спрашивать нечего');

    const session = /portal_session=[^;]+/.exec(cookiesOf(done))[0];
    const settings = await (await get('/settings', session)).text();
    assert.match(settings, /Способы входа[\s\S]*Яндекс<\/span>\s*<span class="badge">Привязан/);
    assert.doesNotMatch(await (await get('/settings')).text(), /Способы входа/);
  });
});

test('кука удалённого аккаунта не ломает вход', skipWithoutDb, async () => {
  await withLogin(async ({ login }) => {
    const cookie = `portal_session=${signSession({ userId: 999, role: 'user' }, SECRET)}`;
    assert.ok((await login('vk', { cookie, answer: null })).asked);
  });
});
