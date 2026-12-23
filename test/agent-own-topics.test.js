// Свои темы агента: про автора и про товары, вперемешку с новостями.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAgentCollect, makeAgentPublish } from '../src/jobs/agent.js';
import { getDraft, moveDraft } from '../src/services/shorts-agent.js';
import { addOwnTopic, approveOwnTopic, listOwnTopics } from '../src/services/agent-topics.js';
import { buildScriptPrompt } from '../src/services/agent-prompts.js';
import { draftCaption } from '../src/services/agent-bot.js';
import { addSource } from '../src/services/news-sources.js';
import { forgetAnnouncements } from '../src/services/announcements.js';
import { registerAsset } from '../src/services/media.js';
import { settingsPage } from '../src/views/settings.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const config = {
  publicBaseUrl: 'https://portal.example',
  adminIdentities: [{ provider: 'tg_widget', externalId: '4242' }],
  telegram: { botToken: 'T', apiUrl: 'https://tg.test' },
  media: { dir: '/tmp/portal-own-topics', ttlHours: 168 }
};
const FACTS = 'Один человек ведёт портал. Код пишет Claude Code, автор ставит задачи.';
const fakeQueue = () => {
  const added = [];
  return { added, add: async (name, data) => added.push({ name, data }) };
};

/** Агент с лентой новостей и моделью, которая возвращает заголовок темы. */
async function agent(pool) {
  forgetAnnouncements();
  await addSource(pool, { title: 'Лента', url: 'https://feed.test/rss' });
  await addSource(pool, { title: 'Вторая', url: 'https://feed.test/more' });
  const items = (feed) => [1, 2, 3, 4]
    .map((n) => `<item><title>Новость ${feed} ${n}</title><link>https://n/${feed}/${n}</link><pubDate>${new Date().toUTCString()}</pubDate></item>`)
    .join('');
  const fetchImpl = async (url) =>
    String(url).startsWith('https://feed.test')
      ? { ok: true, status: 200, text: async () => `<rss><channel>${items(String(url).split('/').pop())}</channel></rss>` }
      : { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  const texts = {
    pickShortTopics: async (list, count) => ({ picks: list.slice(0, count).map((item) => ({ item })) }),
    writeShortScript: async (topic) => ({
      title: topic.title, description: 'О чём.', hashtags: [], headline: 'Р', sentences: ['Раз.']
    })
  };
  const queue = fakeQueue();
  const collect = makeAgentCollect(config, pool, queue, texts, { fetchImpl });
  return async () => {
    const from = queue.added.length;
    await collect({ manual: true });
    const drafts = await Promise.all(queue.added.slice(from).map((job) => getDraft(pool, job.data.shortId)));
    return drafts.map((draft) => draft.topic.kind);
  };
}

test('половина роликов свои: два про автора, один про товар', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    for (const n of [1, 2, 3]) await addOwnTopic(pool, { kind: 'about', title: `Обо мне ${n}`, facts: FACTS });
    await addOwnTopic(pool, { kind: 'product', title: 'Товар', facts: FACTS, productSlug: 'checklist' });
    await pool.query(`INSERT INTO product_states (slug, status) VALUES ('checklist', 'on_sale')`);
    const day = await agent(pool);
    assert.deepEqual(await day(), ['about', 'news']);
    assert.deepEqual(await day(), ['about', 'news']);
    assert.deepEqual(await day(), ['product', 'news']);
    assert.deepEqual(await day(), ['about', 'news']);
    assert.deepEqual(await day(), ['news', 'news'], 'темы кончились — место занимают новости');
  });
});

test('неодобренная тема и товар со скрытой витрины роликом не становятся', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const proposed = await addOwnTopic(pool, { kind: 'about', title: 'Ждёт', facts: FACTS }, 'proposed');
    await addOwnTopic(pool, { kind: 'product', title: 'Товар', facts: FACTS, productSlug: 'checklist' });
    const day = await agent(pool);
    assert.deepEqual(await day(), ['news', 'news']);
    await approveOwnTopic(pool, proposed.id);
    assert.deepEqual(await day(), ['about', 'news']);
    assert.equal((await listOwnTopics(pool)).find((topic) => topic.id === proposed.id).state, 'used');
  });
});

test('ролик о товаре сам уходит только в MAX', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    await addOwnTopic(pool, { kind: 'product', title: 'Товар', facts: FACTS, productSlug: 'checklist' });
    await pool.query(`INSERT INTO product_states (slug, status) VALUES ('checklist', 'on_sale')`);
    assert.deepEqual(await (await agent(pool))(), ['product', 'news']);
    const { rows } = await pool.query(
      `SELECT d.short_id FROM agent_drafts d JOIN agent_topics t ON t.id = d.topic_id WHERE t.kind = 'product'`);
    const shortId = Number(rows[0].short_id);
    const asset = await registerAsset(pool, config, {
      shortId, kind: 'vertical', relativePath: `short-${shortId}/vertical.mp4`, bytes: 10
    });
    await pool.query('UPDATE shorts SET asset_id = $1 WHERE id = $2', [asset.id, shortId]);
    await moveDraft(pool, shortId, { from: ['rendering'], to: 'published' });
    const platforms = ['telegram', 'max', 'instagram', 'youtube'].map((name) => ({
      name, title: name, job: `job-${name}`, ready: async () => true, mode: async () => 'auto'
    }));
    const queue = fakeQueue();
    const fetchImpl = async () => ({ ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) });
    await makeAgentPublish(config, pool, queue, platforms, { fetchImpl })({ shortId });
    assert.deepEqual(queue.added.map((job) => job.name), ['job-max']);
    const caption = draftCaption({ title: 'Т', description: 'О', topic: (await getDraft(pool, shortId)).topic });
    assert.match(caption, /Подробнее: https:\/\/portal\.example\/shop\/checklist$/);
    assert.doesNotMatch(caption, /own:/);
  });
});

test('сценарий: про автора — от первого лица и без продаж, новость — как раньше', () => {
  const about = buildScriptPrompt({ kind: 'about', title: 'Тема', summary: FACTS, url: 'own:1:1' });
  assert.match(about, /от первого лица/);
  assert.match(about, /Ничего не продавай/);
  assert.ok(about.includes(FACTS) && !about.includes('own:1'));
  assert.match(buildScriptPrompt({ kind: 'product', title: 'Т', summary: FACTS }), /чек-лист/);
  const news = buildScriptPrompt({ title: 'Н', summary: 'текст', url: 'https://n/1', source: 'X' });
  assert.match(news, /Опирайся ТОЛЬКО на текст новости/);
  assert.match(news, /Адрес: https:\/\/n\/1/);
});

test('настройки: темы видны вместе с фактами, чужая разметка не проходит', () => {
  const page = settingsPage({
    config, user: { role: 'admin', displayName: 'А' },
    agent: {
      settings: { enabled: true, perDay: 2, runHour: 7, voice: 'ruslan' }, voices: [], recent: [], hasChat: true,
      topics: [{ id: 5, kind: 'about', title: '<b>Т</b>', facts: FACTS, state: 'proposed' }], products: []
    }
  });
  assert.match(page, /data-topic-approve="5"/);
  assert.ok(page.includes(FACTS) && !page.includes('<b>Т</b>'));
});
