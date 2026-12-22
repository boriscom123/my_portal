// «Опубликовать» на сайте для ролика агента.
//
// Кнопка обязана вести ролик туда же, куда «Выложить» в боте: иначе он выходит
// только на сайте, а в каналах его нет — и узнать об этом неоткуда. Второе
// нажатие не должно прислать подписчикам второй пост.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, finalize } from '../src/app.js';
import { signSession } from '../src/lib/jwt.js';
import { registerAsset } from '../src/services/media.js';
import { saveShort, setShortFile, getShortById } from '../src/services/shorts.js';
import { createDraft, getDraft, moveDraft } from '../src/services/shorts-agent.js';
import { withServer } from './helpers/http.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const config = {
  publicBaseUrl: 'https://portal.example',
  jwtSecret: 'x'.repeat(32),
  adminIdentities: [],
  telegram: { botToken: '', botId: '', botUsername: '' },
  google: { clientId: '', clientSecret: '' },
  vapid: { publicKey: '', privateKey: '', subject: '' },
  redis: { url: 'redis://redis:6379', prefix: 'portal:' },
  yandex: { apiKey: '', folderId: '' },
  yandexOauth: { clientId: '', clientSecret: '' },
  tokenEncryptionKey: 'a'.repeat(64),
  media: { dir: '/tmp/portal-agent-site-test', ttlHours: 168 },
  youtube: { clientId: '', clientSecret: '', redirectUri: '/back', mode: 'semi' }
};

async function withFile(pool, shortId) {
  const asset = await registerAsset(pool, config, {
    shortId,
    kind: 'vertical',
    relativePath: `short-${shortId}/vertical.mp4`,
    bytes: 1024
  });
  await setShortFile(pool, shortId, { assetId: asset.id });
  return getShortById(pool, shortId);
}

async function agentShort(pool) {
  const draft = await createDraft(pool, {
    topic: { url: 'https://news/1', title: 'Новость', source: 'X', summary: '' },
    script: { title: 'Ролик агента', description: 'О чём.', hashtags: [], sentences: ['Раз.'] }
  });
  await moveDraft(pool, draft.shortId, { from: ['rendering'], to: 'awaiting' });
  return withFile(pool, draft.shortId);
}

/** Поднимает портал с автором внутри и записывает задачи очереди. */
async function asAdmin(pool, run) {
  const { rows } = await pool.query(
    `INSERT INTO users (display_name, role) VALUES ('Автор', 'admin') RETURNING id`
  );
  const headers = {
    Cookie: `portal_session=${signSession({ userId: Number(rows[0].id), role: 'admin' }, config.jwtSecret)}`,
    'Content-Type': 'application/json'
  };
  const added = [];
  const queue = { add: async (name, data) => added.push({ name, data }) };
  await withServer(finalize(createApp({ config, pool, queue })), async (base) => {
    const publish = async (slug, value) =>
      (
        await fetch(`${base}/api/admin/shorts/${slug}/publish`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ publish: value })
        })
      ).json();
    const editPage = async (slug) =>
      (await fetch(`${base}/short/${slug}/edit`, { headers: { ...headers, Accept: 'text/html' } })).text();
    await run({ publish, editPage, added });
  });
}

test('ролик агента с сайта уходит в каналы — и только один раз', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const short = await agentShort(pool);
    await asAdmin(pool, async ({ publish, editPage, added }) => {
      assert.match(await editPage(short.slug), /Опубликовать и отправить в каналы/);

      const answer = await publish(short.slug, true);
      assert.equal(answer.status, 'published');
      assert.equal(answer.toChannels, true);
      assert.deepEqual(added, [{ name: 'agentPublish', data: { shortId: short.id } }]);
      assert.equal((await getDraft(pool, short.id)).state, 'published');

      await publish(short.slug, false);
      assert.equal((await publish(short.slug, true)).toChannels, false);
      assert.equal(added.length, 1);
    });
  });
});

test('обычный ролик с сайта в каналы сам не уходит', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const { id } = await saveShort(pool, { title: 'Свой ролик' });
    const short = await withFile(pool, id);
    await asAdmin(pool, async ({ publish, editPage, added }) => {
      assert.doesNotMatch(await editPage(short.slug), /отправить в каналы/);
      assert.equal((await publish(short.slug, true)).toChannels, false);
      assert.deepEqual(added, []);
    });
  });
});
