// Свой фон ролика и правописание титров по сценарию.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { correctByScript } from '../src/lib/spoken-script.js';
import { makeAgentRender } from '../src/jobs/agent.js';
import { createDraft, getDraft, moveDraft } from '../src/services/shorts-agent.js';
import { handleAgentUpdate } from '../src/services/agent-replies.js';
import { probeDuration, probeFrameSize } from '../src/lib/ffmpeg.js';
import { withTestDb, skipWithoutDb } from './helpers/db.js';

const needsAll = {
  skip: skipWithoutDb.skip || (spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg не установлен')
};
const seg = (...texts) => texts.map((text, index) => ({ startedMs: index * 1000, endedMs: index * 1000 + 900, text }));
const texts = (segments) => segments.map((segment) => segment.text);

test('ослышки распознавания исправляются по сценарию', () => {
  const heard = seg(
    'Весь код пишет клаут-код, пока я ставлю задачи и принимаю решение.',
    'На портале уже 10 видео уроков, новости и доска идей.',
    'Код полностью открыт для всех на гидхап.',
    'Создание сервисов доступ на любому.'
  );
  assert.deepEqual(texts(correctByScript(heard, [
    'Весь код пишет Claude Code, пока я ставлю задачи и принимаю решения.',
    'На портале уже десять видеоуроков, новости и доска идей.',
    'Код полностью открыт для всех на GitHub.',
    'Создание сервисов доступно любому.'
  ])), [
    'Весь код пишет Claude Code, пока я ставлю задачи и принимаю решения.',
    'На портале уже десять видеоуроков, новости и доска идей.',
    'Код полностью открыт для всех на GitHub.',
    'Создание сервисов доступно любому.'
  ]);
});

test('сказанное иначе остаётся как сказано, время реплик прежнее', () => {
  const heard = seg('Привет, это мой собственный рассказ.', 'Сервер молчал целый день!');
  const fixed = correctByScript(heard, ['Сервер молчал восемь часов.', 'Помогла перезагрузка.']);
  assert.deepEqual(fixed, heard);
  assert.deepEqual(correctByScript(heard, []), heard);
});

test('фото и видео автора становятся фоном, голос не теряется', needsAll, async () => {
  await withTestDb(async (pool) => {
    const config = {
      publicBaseUrl: 'https://portal.example', adminIdentities: [{ provider: 'tg_widget', externalId: '4242' }],
      telegram: { botToken: 'T', apiUrl: 'https://tg.test' },
      media: { dir: await mkdtemp(path.join(tmpdir(), 'backdrop-')), ttlHours: 168 }
    };
    const make = (...args) => spawnSync('ffmpeg', ['-v', 'error', ...args, 'pipe:1'], { maxBuffer: 1 << 26 }).stdout;
    const files = {
      // Красное горизонтальное фото и зелёное видео короче своей доли.
      photo: make('-f', 'lavfi', '-i', 'color=red:s=640x360', '-frames:v', '1', '-f', 'mjpeg'),
      video: make('-f', 'lavfi', '-i', 'color=green:s=360x640:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'matroska'),
      voice: make('-f', 'lavfi', '-i', 'sine=frequency=300:duration=4', '-f', 'wav')
    };
    const downloads = [];
    const said = [];
    const fetchImpl = async (url, options = {}) => {
      if (String(url).endsWith('/getFile')) {
        return Response.json({ ok: true, result: { file_path: JSON.parse(options.body).file_id } });
      }
      if (String(url).includes('/file/')) {
        const name = String(url).split('/').pop();
        downloads.push(name);
        return new Response(files[name]);
      }
      if (typeof options.body === 'string') said.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: { message_id: 9 } });
    };
    const speech = { transcribe: async () => ({ segments: seg('Раз.') }) };
    const render = makeAgentRender(config, pool, { tts: null, speech, fetchImpl });
    const { shortId } = await createDraft(pool, {
      topic: { url: 'https://n/1', title: 'Н', summary: '' },
      script: { title: 'Ролик', description: 'О', hashtags: [], headline: 'Р', sentences: ['Раз.'] }
    });
    await moveDraft(pool, shortId, { from: ['rendering'], to: 'awaiting', fields: { voice: 'author', authorFileId: 'voice' } });
    const jobs = [];
    const queue = { add: async (name) => jobs.push(name) };
    const from = { id: 4242 };
    const press = (action) =>
      handleAgentUpdate(config, pool, queue, { callback_query: { id: '1', from, data: `agent:${action}:${shortId}` } }, fetchImpl);
    const send = (message) => handleAgentUpdate(config, pool, queue, { message: { from, ...message } }, fetchImpl);
    const output = path.join(config.media.dir, `short-${shortId}/vertical.mp4`);
    // Цвет точки у края кадра: там нет ни знака, ни титров.
    const colorAt = (second) => [...spawnSync('ffmpeg', [
      '-v', 'error', '-ss', String(second), '-i', output, '-frames:v', '1', '-vf', 'crop=2:2:10:1800,scale=1:1',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'
    ]).stdout];

    assert.equal(await send({ message_id: 1, photo: [{ file_id: 'photo' }] }), false, 'без кнопки фото не наше');
    await press('backdrop');
    await press('build');
    assert.equal((await getDraft(pool, shortId)).state, 'backdrop_wait', 'без кадров собирать нечего');
    said.length = 0;
    // Альбом пришёл вразнобой и с повтором: порядок — по номерам сообщений.
    const album = { media_group_id: 'A' };
    await send({ message_id: 12, ...album, video: { file_id: 'video' } });
    await send({ message_id: 11, ...album, photo: [{ file_id: 'small' }, { file_id: 'photo' }] });
    await send({ message_id: 12, ...album, video: { file_id: 'video' } });
    assert.equal(said.length, 1, 'на альбом один ответ');
    await press('build');
    assert.deepEqual(jobs, ['agentRender']);
    await render({ shortId });

    const draft = await getDraft(pool, shortId);
    assert.equal(draft.state, 'awaiting');
    assert.equal(draft.voice, 'author', 'голос автора остался');
    assert.deepEqual(await probeFrameSize(output), { width: 1080, height: 1920 });
    assert.ok(Math.abs((await probeDuration(output)) - 4) < 0.3, 'длина — по голосу');
    const [red, green] = [colorAt(1), colorAt(3.5)];
    assert.ok(red[0] > 100 && red[1] < 60, `первым идёт фото: ${red}`);
    assert.ok(green[1] > 50 && green[0] < 60, `вторым видео, по кругу: ${green}`);

    // Пересборка берёт кадры из архива, а «Обычный фон» их снимает.
    downloads.length = 0;
    await moveDraft(pool, shortId, { from: ['awaiting'], to: 'rendering' });
    await render({ shortId });
    assert.deepEqual(downloads, ['voice']);
    await press('backdrop');
    await press('plain');
    await render({ shortId });
    assert.ok(colorAt(1)[0] < 60, 'вернулся обычный фон');
    const { rows } = await pool.query('SELECT path, state FROM agent_backdrops');
    for (const row of rows) {
      assert.equal(row.state, 'old');
      await access(path.join(config.media.dir, row.path));
    }
  });
});
