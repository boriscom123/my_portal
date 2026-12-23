// Архив голоса автора: сохранить запись, разрезать на фразы, отдать концовку.
//
// Концовка — фраза, которую автор отметил в настройках. Бот тогда просит
// надиктовать текст без неё и добавляет её в конец сам. В ролики с
// синтезатором готовые фразы не идут: смена голоса посреди ролика слышна.
// Вызывается из src/jobs/agent.js, agent-replies.js, маршрутов и настроек.
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { mediaPath } from './media.js';
import { probeDuration, runFfmpeg } from '../lib/ffmpeg.js';

export const ENDINGS = ['subscribe', 'checklist'];
const DIR = 'voice';
// Запас по краям фразы: распознавание отмечает границы слов приблизительно.
const EDGE_MS = 120;

/** Какая концовка нужна ролику на эту тему. */
export function endingKind(topic) {
  return topic?.kind === 'product' ? 'checklist' : 'subscribe';
}

/** Собирает куски распознавания в предложения: фраза кончается точкой. */
export function toPhrases(segments, totalMs) {
  const phrases = [];
  let open = null;
  for (const segment of segments) {
    const text = String(segment.text ?? '').trim();
    if (!text) continue;
    if (open) {
      open.text += ` ${text}`;
      open.endedMs = segment.endedMs;
    } else {
      open = { text, startedMs: segment.startedMs, endedMs: segment.endedMs };
    }
    if (/[.!?…]["»)]*$/.test(text)) {
      phrases.push(open);
      open = null;
    }
  }
  if (open) phrases.push(open);
  // Запас не заходит на соседнюю фразу.
  return phrases
    .map((phrase, index) => ({
      text: phrase.text,
      startedMs: Math.max(phrases[index - 1]?.endedMs ?? 0, phrase.startedMs - EDGE_MS),
      endedMs: Math.min(phrases[index + 1]?.startedMs ?? totalMs, phrase.endedMs + EDGE_MS)
    }))
    .filter((phrase) => phrase.endedMs - phrase.startedMs >= 200);
}

/** Сохраняет запись и её фразы. Повтор с той же записью ничего не делает. */
export async function archiveRecording(pool, config, { fileId, shortId, audio, segments }) {
  const { rows } = await pool.query(
    `INSERT INTO voice_recordings (file_id, short_id, path) VALUES ($1, $2, '')
     ON CONFLICT (file_id) DO NOTHING RETURNING id`,
    [fileId, shortId]
  );
  if (!rows.length) return null;
  const id = Number(rows[0].id);
  const dir = `${DIR}/${id}`;
  try {
    await mkdir(mediaPath(config, dir), { recursive: true });
    // m4a, а не ogg: его играет и Safari на телефоне автора.
    const encode = (relative, cut = []) =>
      runFfmpeg([
        '-hide_banner', '-loglevel', 'error',
        ...cut,
        '-i', audio,
        '-c:a', 'aac', '-b:a', '160k',
        '-y', mediaPath(config, relative)
      ]);
    await encode(`${dir}/full.m4a`);
    await pool.query('UPDATE voice_recordings SET path = $2 WHERE id = $1', [id, `${dir}/full.m4a`]);
    const totalMs = Math.round((await probeDuration(audio)) * 1000);
    for (const [index, phrase] of toPhrases(segments, totalMs).entries()) {
      const relative = `${dir}/${index + 1}.m4a`;
      await encode(relative, ['-ss', String(phrase.startedMs / 1000), '-to', String(phrase.endedMs / 1000)]);
      await pool.query(
        `INSERT INTO voice_phrases (recording_id, position, text, duration_ms, path)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, index + 1, phrase.text, phrase.endedMs - phrase.startedMs, relative]
      );
    }
    return id;
  } catch (error) {
    // Половина архива хуже, чем никакого: следующая сборка сохранит заново.
    await removeRecording(pool, config, id);
    throw error;
  }
}

const toPhrase = (row) => ({
  id: Number(row.id),
  recordingId: Number(row.recording_id),
  text: row.text,
  durationMs: row.duration_ms,
  path: row.path,
  ending: row.ending
});

export async function listPhrases(pool) {
  const { rows } = await pool.query(
    'SELECT * FROM voice_phrases ORDER BY (ending IS NULL), recording_id DESC, position'
  );
  return rows.map(toPhrase);
}

export async function getPhrase(pool, id) {
  const { rows } = await pool.query('SELECT * FROM voice_phrases WHERE id = $1', [id]);
  return rows.length ? toPhrase(rows[0]) : null;
}

export async function getRecording(pool, id) {
  const { rows } = await pool.query('SELECT id, path FROM voice_recordings WHERE id = $1', [id]);
  return rows[0] ?? null;
}

/** Фраза-концовка для темы, если автор её отметил. */
export async function endingFor(pool, topic) {
  const { rows } = await pool.query('SELECT * FROM voice_phrases WHERE ending = $1', [
    endingKind(topic)
  ]);
  return rows.length ? toPhrase(rows[0]) : null;
}

/** Отмечает фразу концовкой; null снимает отметку. */
export async function setEnding(pool, id, ending) {
  if (ending !== null && !ENDINGS.includes(ending)) throw new Error('Неизвестный вид концовки');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (ending) await client.query('UPDATE voice_phrases SET ending = NULL WHERE ending = $1', [ending]);
    const { rowCount } = await client.query('UPDATE voice_phrases SET ending = $2 WHERE id = $1', [id, ending]);
    // Фразы нет — прежняя концовка остаётся на месте.
    await client.query(rowCount ? 'COMMIT' : 'ROLLBACK');
    return rowCount > 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function removePhrase(pool, config, id) {
  const { rows } = await pool.query('DELETE FROM voice_phrases WHERE id = $1 RETURNING path', [id]);
  if (rows.length) await rm(mediaPath(config, rows[0].path), { force: true });
  return rows.length > 0;
}

/** Удаляет запись целиком, вместе с её фразами. */
export async function removeRecording(pool, config, id) {
  const { rowCount } = await pool.query('DELETE FROM voice_recordings WHERE id = $1', [id]);
  if (rowCount) await rm(mediaPath(config, path.join(DIR, String(Number(id)))), { recursive: true, force: true });
  return rowCount > 0;
}
