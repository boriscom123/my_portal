// Резервные копии на Яндекс Диске автора: отправить, забрать последнюю.
//
// Задача — единственная часть копирования, которой нужен доступ к Диску: токен
// лежит в базе зашифрованным, и достаёт его портал. Копию сюда приносят уже
// зашифрованной.
// Вызывается из scripts/backup.sh внутри контейнера api:
//   node src/backup-disk.js put ИМЯ < копия
//   node src/backup-disk.js get > последняя копия
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { diskDownloadUrl, loadIntegration } from './services/disk.js';

const API = 'https://cloud-api.yandex.net/v1/disk/resources';
const FOLDER = 'disk:/Копии портала';
// Только свои файлы: в папку человек мог положить что-то ещё.
const BACKUP_NAME = /^portal-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gpg$/;
export const KEEP = 14;

function makeDisk(token, fetchImpl) {
  const headers = { Authorization: `OAuth ${token}` };
  return async (path, params, { method = 'GET', allow = [] } = {}) => {
    const response = await fetchImpl(`${API}${path}?${new URLSearchParams(params)}`, {
      method,
      headers,
      signal: AbortSignal.timeout(60_000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok && !allow.includes(response.status)) {
      throw new Error(`Яндекс Диск отказал (${response.status}): ${body.message ?? 'без объяснения'}`);
    }
    return body;
  };
}

/** Свои копии, свежие первыми: дата стоит в имени. */
async function listBackups(disk) {
  const body = await disk('', { path: FOLDER, limit: 1000 });
  return (body._embedded?.items ?? [])
    .map((item) => item.name)
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .reverse();
}

/** Кладёт копию, сверяет её с отправленной и только потом убирает старые. */
export async function putBackup(token, name, data, fetchImpl = fetch) {
  if (!BACKUP_NAME.test(name)) throw new Error('имя копии не по образцу');
  if (!data.length) throw new Error('копия пустая');
  const disk = makeDisk(token, fetchImpl);
  // 409 — папка уже есть.
  await disk('', { path: FOLDER }, { method: 'PUT', allow: [409] });
  const path = `${FOLDER}/${name}`;
  const { href } = await disk('/upload', { path, overwrite: 'true' });
  const sent = await fetchImpl(href, {
    method: 'PUT',
    body: data,
    signal: AbortSignal.timeout(15 * 60_000)
  });
  if (!sent.ok) throw new Error(`Яндекс Диск не принял копию (${sent.status})`);

  const md5 = createHash('md5').update(data).digest('hex');
  let stored = {};
  // После приёма Диск ещё дописывает файл у себя.
  for (let attempt = 0; attempt < 10 && stored.md5 !== md5; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 3000));
    stored = await disk('', { path, fields: 'md5' }, { allow: [404] });
  }
  if (stored.md5 !== md5) throw new Error('копия на Диске не совпала с отправленной');

  const old = (await listBackups(disk)).slice(KEEP);
  for (const item of old) {
    await disk('', { path: `${FOLDER}/${item}`, permanently: 'true' }, { method: 'DELETE' });
  }
  return { removed: old.length };
}

export async function getLatestBackup(token, fetchImpl = fetch) {
  const [name] = await listBackups(makeDisk(token, fetchImpl));
  if (!name) throw new Error('на Диске нет ни одной копии');
  const response = await fetchImpl(await diskDownloadUrl(token, `${FOLDER}/${name}`, fetchImpl));
  if (!response.ok) throw new Error(`копия не скачалась (${response.status})`);
  return { name, data: Buffer.from(await response.arrayBuffer()) };
}

async function main([command, name]) {
  const config = loadConfig();
  const pool = createPool(config.db);
  try {
    const access = await loadIntegration(pool, config, 'yandex-disk');
    if (!access) throw new Error('Яндекс Диск не подключён');
    if (command === 'put') {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const { removed } = await putBackup(access.token, name, Buffer.concat(chunks));
      console.error(`Копия на Диске, старых убрано: ${removed}`);
    } else if (command === 'get') {
      const latest = await getLatestBackup(access.token);
      console.error(`Последняя копия: ${latest.name}`);
      await new Promise((resolve) => process.stdout.write(latest.data, resolve));
    } else {
      throw new Error('нужно put ИМЯ или get');
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
