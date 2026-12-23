// Архив голоса автора: фразы сохраняются, отмеченная концовка подставляется.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeAgentRender } from '../src/jobs/agent.js';
import { createDraft, getDraft, moveDraft } from '../src/services/shorts-agent.js';
import { handleAgentUpdate } from '../src/services/agent-replies.js';
import { listPhrases, removeRecording, setEnding, toPhrases } from '../src/services/voice-archive.js';
import { createApp, finalize } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { signSession } from '../src/lib/jwt.js';
import { probeDuration } from '../src/lib/ffmpeg.js';
import { withServer } from './helpers/http.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const needsAll = {
  skip: skipWithoutDb.skip || (spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg не установлен')
};
const SEGMENTS = [
  { startedMs: 0, endedMs: 900, text: 'Первая фраза' },
  { startedMs: 900, endedMs: 1500, text: 'из двух кусков.' },
  { startedMs: 1700, endedMs: 2900, text: 'Подписывайтесь!' }
];
const SCRIPT = {
  title: 'Ролик', description: 'О чём.', hashtags: [], headline: 'Р',
  sentences: ['Начало текста.', 'Концовка из сценария.']
};

test('куски распознавания собираются в предложения, запас не лезет на соседей', () => {
  const phrases = toPhrases(SEGMENTS, 3000);
  assert.deepEqual(phrases.map((phrase) => phrase.text), ['Первая фраза из двух кусков.', 'Подписывайтесь!']);
  assert.deepEqual(phrases.map((p) => [p.startedMs, p.endedMs]), [[0, 1620], [1580, 3000]]);
});

test('диктовка сохраняется, а отмеченная концовка добавляется сама', needsAll, async () => {
  await withTestDb(async (pool) => {
    const config = loadConfig({
      PUBLIC_BASE_URL: 'https://portal.example', DB_HOST: 'x', DB_NAME: 'x', DB_USER: 'x', DB_PASS: 'x',
      JWT_SECRET: 'x'.repeat(32), TOKEN_ENCRYPTION_KEY: 'a'.repeat(64), REDIS_URL: 'redis://redis:6379',
      ADMIN_IDENTITIES: 'tg_widget:4242', TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_API_URL: 'https://tg.test',
      MEDIA_DIR: await mkdtemp(path.join(tmpdir(), 'voice-'))
    });
    const tone = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=3', '-f', 'wav', 'pipe:1']).stdout;
    const said = [];
    const fetchImpl = async (url, options = {}) => {
      if (String(url).endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'voice.ogg' } });
      if (String(url).includes('/file/')) return new Response(tone);
      if (typeof options.body === 'string') said.push(JSON.parse(options.body).text ?? '');
      return Response.json({ ok: true, result: { message_id: 9 } });
    };
    const queue = { add: async () => {} };
    const speech = { transcribe: async () => ({ segments: SEGMENTS }) };
    const render = makeAgentRender(config, pool, { tts: null, speech, fetchImpl });
    const dictate = async (n) => {
      const { shortId } = await createDraft(pool, { topic: { url: `https://n/${n}`, title: `Н${n}`, summary: '' }, script: { ...SCRIPT, title: `Ролик ${n}` } });
      await moveDraft(pool, shortId, { from: ['rendering'], to: 'awaiting' });
      const from = { id: 4242 };
      await handleAgentUpdate(config, pool, queue, { callback_query: { id: '1', from, data: `agent:voice:${shortId}` } }, fetchImpl);
      await handleAgentUpdate(config, pool, queue, { message: { from, voice: { file_id: `V${n}` } } }, fetchImpl);
      await render({ shortId });
      assert.equal((await getDraft(pool, shortId)).state, 'awaiting');
      const { rows } = await pool.query('SELECT transcript FROM shorts WHERE id = $1', [shortId]);
      return {
        shortId, transcript: rows[0].transcript,
        seconds: await probeDuration(path.join(config.media.dir, `short-${shortId}/vertical.mp4`))
      };
    };

    const first = await dictate(1);
    assert.match(said.find((text) => text.startsWith('🎙 Пришлите')), /Концовка из сценария/);
    const phrases = await listPhrases(pool);
    assert.deepEqual(phrases.map((phrase) => phrase.text), ['Первая фраза из двух кусков.', 'Подписывайтесь!']);

    // Пересборка с той же записью вторую копию не заводит.
    await moveDraft(pool, first.shortId, { from: ['awaiting'], to: 'rendering' });
    await render({ shortId: first.shortId });
    assert.equal((await listPhrases(pool)).length, 2);

    await setEnding(pool, phrases[1].id, 'subscribe');
    said.length = 0;
    const second = await dictate(2);
    const ask = said.find((text) => text.startsWith('🎙 Пришлите'));
    assert.match(ask, /Начало текста\.\n\nКонцовку не читайте, добавлю сохранённую: «Подписывайтесь!»/);
    assert.doesNotMatch(ask, /Концовка из сценария/);
    assert.equal(second.transcript, `${first.transcript} Подписывайтесь!`);
    assert.ok(second.seconds > first.seconds + 1, `${first.seconds} → ${second.seconds}`);

    // Новая отметка сменяет прежнюю, а отметка несуществующей фразы её не снимает.
    const fresh = (await listPhrases(pool)).at(1);
    assert.equal(await setEnding(pool, 9999, 'subscribe'), false);
    assert.equal((await listPhrases(pool)).filter((phrase) => phrase.ending).length, 1);
    await setEnding(pool, fresh.id, 'subscribe');
    assert.deepEqual((await listPhrases(pool)).filter((phrase) => phrase.ending).map((p) => p.id), [fresh.id]);

    // Слушать может только автор.
    const { rows } = await pool.query(`INSERT INTO users (display_name, role) VALUES ('А', 'admin'), ('Г', 'user') RETURNING id, role`);
    await withServer(finalize(createApp({ config, pool })), async (base) => {
      const get = (row) => fetch(`${base}/api/admin/voice/phrases/${phrases[0].id}/audio`, {
        headers: row ? { Cookie: `portal_session=${signSession({ userId: Number(row.id), role: row.role }, config.jwtSecret)}` } : {}
      });
      const mine = await get(rows[0]);
      assert.equal(mine.status, 200);
      assert.ok((await mine.arrayBuffer()).byteLength > 500);
      assert.equal((await get(rows[1])).status, 403);
      assert.equal((await get(null)).status, 401);
    });

    const file = path.join(config.media.dir, phrases[0].path);
    await access(file);
    await removeRecording(pool, config, phrases[0].recordingId);
    await assert.rejects(access(file));
  });
});
