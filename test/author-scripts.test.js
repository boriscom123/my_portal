// Ролики, которые записывает автор: сценарий, запись, сборка. И отчёт по Instagram.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAgentCollect, makeAgentRender } from '../src/jobs/agent.js';
import { makeInstagramReport } from '../src/jobs/instagram-report.js';
import { createDraft, getDraft, moveDraft } from '../src/services/shorts-agent.js';
import { addOwnTopic } from '../src/services/agent-topics.js';
import { handleAgentUpdate } from '../src/services/agent-replies.js';
import { openingProblem } from '../src/services/agent-prompts.js';
import { reportText } from '../src/services/instagram-stats.js';
import { createTexts } from '../src/services/texts.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const config = {
  publicBaseUrl: 'https://portal.example',
  adminIdentities: [{ provider: 'tg_widget', externalId: '4242' }],
  telegram: { botToken: 'T', apiUrl: 'https://tg.test' },
  media: { dir: '/tmp/portal-author-scripts', ttlHours: 168 }
};
const script = (title) => ({
  title, description: 'О чём.', hashtags: [], headline: 'Сервер упал', sentences: ['Сервер молчал восемь часов.', 'Вот почему.']
});

/** Бот с подменой Telegram и очередью, задачи которой выполняет тест. */
function stage(pool) {
  const said = [];
  const jobs = [];
  const fetchImpl = async (url, options = {}) => {
    said.push({ method: String(url).split('/').pop(), ...JSON.parse(options.body ?? '{}') });
    return Response.json({ ok: true, result: { message_id: said.length } });
  };
  const queue = { add: async (name, data) => jobs.push({ name, data }) };
  const texts = { writeShortScript: async (topic, options) => script(options?.instruction ? 'Новый' : topic.title) };
  const from = { id: 4242 };
  return {
    said, jobs, texts, queue, fetchImpl,
    render: makeAgentRender(config, pool, { tts: null, texts, fetchImpl }),
    press: (action, id) =>
      handleAgentUpdate(config, pool, queue, { callback_query: { id: '1', from, data: `agent:${action}:${id}` } }, fetchImpl),
    send: (message) => handleAgentUpdate(config, pool, queue, { message: { from, ...message } }, fetchImpl)
  };
}

test('сценарий приходит автору без сборки и уходит в ролик с голосом и кадрами', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const { said, jobs, render, press, send } = stage(pool);
    const { shortId } = await createDraft(pool, {
      topic: { url: 'own:1', kind: 'about', title: 'Тема', summary: '' }, script: script('Тема'), byAuthor: true
    });
    const draft = () => getDraft(pool, shortId);
    assert.deepEqual(await render({ shortId }), { script: true });
    assert.equal((await draft()).state, 'script');
    assert.match(said[0].text, /Сервер молчал восемь часов\.\n\nВот почему/);
    assert.doesNotMatch(JSON.stringify(said[0].reply_markup), /:publish:/);
    await press('publish', shortId);
    assert.equal((await draft()).state, 'script', 'без записи выкладывать нечего');

    // Кадры, потом голос — и только тогда одна сборка.
    await press('backdrop', shortId);
    await send({ message_id: 5, photo: [{ file_id: 'photo' }] });
    assert.match(JSON.stringify(said.at(-1).reply_markup), /Дальше: голос/);
    await press('build', shortId);
    assert.equal((await draft()).state, 'voice_wait');
    assert.equal(jobs.length, 0);
    await send({ message_id: 6, voice: { file_id: 'voice' } });
    assert.equal(jobs.length, 1);
    const ready = await draft();
    assert.deepEqual([ready.state, ready.voice, ready.authorFileId], ['rendering', 'author', 'voice']);
    const { rows } = await pool.query('SELECT state FROM agent_backdrops');
    assert.deepEqual(rows, [{ state: 'used' }]);
    assert.ok(said.some((call) => call.method === 'editMessageText'), 'кнопки у сценария сняты');

    // «Переделать» готовый: снова сценарий, а не синтезатор.
    await moveDraft(pool, shortId, { from: ['rendering'], to: 'awaiting' });
    await press('redo', shortId);
    await send({ message_id: 7, text: 'короче' });
    await render(jobs.at(-1).data);
    const again = await draft();
    assert.deepEqual([again.state, again.script.title, again.authorFileId], ['script', 'Новый', null]);

    await press('synth', shortId);
    assert.deepEqual([(await draft()).state, (await draft()).byAuthor], ['rendering', false]);
  });
});

test('из кадра в голос: прежнее видео не подменяет надиктованное', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const { press, send, jobs } = stage(pool);
    const { shortId } = await createDraft(pool, { topic: { url: 'own:2', kind: 'about', title: 'Т' }, script: script('Т'), byAuthor: true });
    await moveDraft(pool, shortId, { from: ['rendering'], to: 'awaiting', fields: { voice: 'film', authorFileId: 'film' } });
    await press('backdrop', shortId);
    await send({ message_id: 5, photo: [{ file_id: 'photo' }] });
    await press('build', shortId);
    const draft = await getDraft(pool, shortId);
    assert.deepEqual([draft.state, draft.authorFileId], ['voice_wait', null]);
    await press('publish', shortId);
    assert.equal((await getDraft(pool, shortId)).state, 'voice_wait');
    assert.equal(jobs.length, 0);
  });
});

test('в день один сценарий автору, о конце тем предупреждаем', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    const { said, jobs, queue, texts, fetchImpl } = stage(pool);
    const facts = 'Один человек ведёт портал. Код пишет Claude Code, автор ставит задачи.';
    for (const n of [1, 2]) await addOwnTopic(pool, { kind: 'about', title: `Обо мне ${n}`, facts });
    const collect = makeAgentCollect(config, pool, queue, texts, { fetchImpl });
    await collect({});
    const drafts = await Promise.all(jobs.map((job) => getDraft(pool, job.data.shortId)));
    assert.deepEqual(drafts.map((draft) => draft.byAuthor), [true]);
    assert.match(said[0].text, /Тем про вас осталось: 1/);
    // Второй сбор за день сценарий автору не повторяет.
    await collect({});
    assert.equal(jobs.length, 1);
  });
});

test('раскачка в первой фразе отправляет сценарий на вторую попытку', async () => {
  for (const slow of ['Хотите узнать, как работает ИИ?', 'Привет всем!', 'Сегодня вышла новая модель.']) {
    assert.match(openingProblem([slow]), /раскачка/, slow);
  }
  assert.match(openingProblem(['Эта первая фраза растянулась настолько сильно что её никто до конца слушать точно не станет.']), /длиннее/);
  for (const sharp of ['Claude заблокировал мой аккаунт.', 'Приветственный экран сломал вход.', 'Вы пользуетесь Gemini вполсилы.']) assert.equal(openingProblem([sharp]), '');

  const asked = [];
  const answers = ['Хотите узнать больше?', 'Сервер упал ночью.'];
  const fetchImpl = async (url, options) => {
    asked.push(options.body);
    const sentences = [answers[asked.length - 1], 'слово '.repeat(40)];
    const text = JSON.stringify({ title: 'Т', description: 'О', hashtags: [], headline: 'Р', sentences });
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  };
  const texts = createTexts({ gemini: { apiKey: 'k', model: 'm', models: ['m'] } }, fetchImpl);
  const result = await texts.writeShortScript({ title: 'Н', summary: 'текст' });
  assert.equal(result.sentences[0], 'Сервер упал ночью.');
  assert.equal(asked.length, 2);
  assert.match(asked[1], /раскачка/);
});

const now = Date.parse('2026-12-28T07:00:00Z');
const reel = (id, skipRate, views, days = 1) => ({
  id, title: `Ролик ${id}`, url: `https://i/${id}`, at: new Date(now - days * 86400_000), views, skipRate, watchSeconds: 9.6
});

test('отчёт сравнивает подачи и не делает выводов по паре роликов', () => {
  const text = reportText({
    reels: [reel('a', 30, 200), reel('b', 80, 100), reel('c', 50, 100, 40), reel('d', 1, 3)],
    variants: new Map([['a', 'film'], ['b', 'synth'], ['d', 'synth']]),
    followers: 5, before: 3, now
  });
  assert.match(text, /Подписчиков: 5 \(\+2/);
  assert.match(text, /Новых роликов: 3/);
  assert.match(text, /Вы в кадре, роликов: 1\nсразу пролистывают 30%, смотрят 10 с, просмотров 200\nроликов мало/);
  assert.match(text, /Выложенные вручную, роликов: 1/);
  assert.match(text, /Лучший за неделю:\n«Ролик a»[\s\S]*Слабый за неделю:\n«Ролик b»/);
});

test('отчёт собирается из ответов площадки и помнит подписчиков', skipWithoutDb, async () => {
  await withTestDb(async (pool) => {
    await pool.query(`INSERT INTO instagram_followers VALUES ('2020-01-01', 3)`);
    const said = [];
    const fetchImpl = async (url, options = {}) => {
      const address = String(url);
      if (address.startsWith('https://tg.test')) {
        said.push(JSON.parse(options.body).text);
        return Response.json({ ok: true, result: { message_id: 1 } });
      }
      assert.match(address, /access_token=TOKEN/);
      if (address.includes('/insights')) {
        // Один ролик без статистики не должен уронить отчёт.
        if (address.includes('/2/')) return Response.json({ error: { message: 'нет' } }, { status: 400 });
        return Response.json({ data: [{ name: 'views', values: [{ value: 90 }] }, { name: 'reels_skip_rate', values: [{ value: 40 }] }] });
      }
      if (address.includes('/me/media')) {
        const base = { permalink: 'https://i', timestamp: new Date().toISOString(), caption: 'Подпись', media_product_type: 'REELS' };
        return Response.json({ data: [{ ...base, id: '1' }, { ...base, id: '2' }, { ...base, id: '3', media_product_type: 'FEED' }] });
      }
      return Response.json({ followers_count: 10 });
    };
    const report = makeInstagramReport(config, pool, { fetchImpl, access: async () => ({ token: 'TOKEN' }) });
    assert.deepEqual(await report(), { reels: 1 });
    assert.match(said[0], /Подписчиков: 10 \(\+7/);
    const { rows } = await pool.query('SELECT followers FROM instagram_followers ORDER BY day');
    assert.deepEqual(rows.map((row) => row.followers), [3, 10]);
  });
});
