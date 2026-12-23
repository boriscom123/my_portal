// Свой фон ролика агента: кадры автора от сообщения в боте до готовой подложки.
// Вызывается из src/services/agent-replies.js и src/jobs/agent.js.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { mediaPath } from './media.js';
import { downloadBotFile } from './agent-bot.js';
import { runFfmpeg } from '../lib/ffmpeg.js';
import { ffmpegArgsForBackdropMaster, ffmpegArgsForBackdropPart } from '../lib/agent-video.js';

// Больше десяти кадров на минуту — мелькание.
export const BACKDROP_LIMIT = 10;
const DIR = 'backdrop';

/** Начинает новый набор: присланное раньше, но не собранное, уходит в архив. */
export async function startBackdrops(pool, shortId) {
  await pool.query(`UPDATE agent_backdrops SET state = 'old' WHERE short_id = $1 AND state = 'new'`, [shortId]);
}

/**
 * Добавляет кадр. Возвращает, сколько их стало и первый ли он в альбоме:
 * на альбом бот отвечает один раз.
 */
export async function addBackdrop(pool, { shortId, messageId, album = null, kind, fileId }) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE album = $2)::int AS same
       FROM agent_backdrops WHERE short_id = $1 AND state = 'new'`,
    [shortId, album]
  );
  if (rows[0].n >= BACKDROP_LIMIT) return { full: true, count: rows[0].n, first: rows[0].same === 0 };
  const { rowCount } = await pool.query(
    `INSERT INTO agent_backdrops (short_id, message_id, album, kind, file_id)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (short_id, message_id) DO NOTHING`,
    [shortId, messageId, album, kind, fileId]
  );
  return { count: rows[0].n + rowCount, first: rows[0].same === 0 && rowCount > 0 };
}

/** Берёт присланные кадры в ролик вместо прежних. Сколько взято. */
export async function useBackdrops(pool, shortId) {
  // Одним запросом: сбой посередине не должен оставить ролик без фона.
  const { rows } = await pool.query(
    `UPDATE agent_backdrops SET state = CASE state WHEN 'new' THEN 'used' ELSE 'old' END
      WHERE short_id = $1 AND state IN ('new', 'used')
        AND EXISTS (SELECT 1 FROM agent_backdrops WHERE short_id = $1 AND state = 'new')
      RETURNING state`,
    [shortId]
  );
  return rows.filter((row) => row.state === 'used').length;
}

/** Возвращает ролику обычный фон. */
export async function dropBackdrops(pool, shortId) {
  await pool.query(`UPDATE agent_backdrops SET state = 'old' WHERE short_id = $1`, [shortId]);
}

/** Готовый кадр в архиве: скачивается и приводится к вертикали один раз. */
async function masterOf(pool, config, row, dir, fetchImpl) {
  if (row.path) return mediaPath(config, row.path);
  await mkdir(mediaPath(config, DIR), { recursive: true });
  const relative = `${DIR}/${row.id}.${row.kind === 'photo' ? 'jpg' : 'mp4'}`;
  const raw = await downloadBotFile(config, row.file_id, `${dir}/backdrop-raw`, fetchImpl);
  await runFfmpeg(ffmpegArgsForBackdropMaster({ input: raw, kind: row.kind, output: mediaPath(config, relative) }));
  await rm(raw, { force: true });
  await pool.query('UPDATE agent_backdrops SET path = $2 WHERE id = $1', [row.id, relative]);
  return mediaPath(config, relative);
}

/** Подложка на всю длину ролика; null — автор своего фона не давал. */
export async function buildBackdrop({ pool, config, shortId, durationSeconds, dir, fetchImpl }) {
  const { rows } = await pool.query(
    `SELECT * FROM agent_backdrops WHERE short_id = $1 AND state = 'used' ORDER BY message_id`,
    [shortId]
  );
  if (!rows.length) return null;
  const parts = [];
  for (const [index, row] of rows.entries()) {
    const output = `${dir}/backdrop-${index}.mp4`;
    // Последний кадр — с запасом: подложка короче голоса обрезала бы концовку.
    const seconds = durationSeconds / rows.length + (index === rows.length - 1 ? 0.5 : 0);
    const input = await masterOf(pool, config, row, dir, fetchImpl);
    await runFfmpeg(ffmpegArgsForBackdropPart({ input, kind: row.kind, seconds, output }));
    parts.push(output);
  }
  const list = `${dir}/backdrop.txt`;
  await writeFile(list, parts.map((file) => `file '${file}'`).join('\n'));
  const output = `${dir}/backdrop.mp4`;
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-y', output]);
  return output;
}
