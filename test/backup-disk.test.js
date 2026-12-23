// Копии на Яндекс Диске: чужие файлы целы, старые уходят только после проверки новой.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getLatestBackup, KEEP, putBackup } from '../src/backup-disk.js';

const day = (n) => `portal-2026-11-${String(n).padStart(2, '0')}-0230.tar.gpg`;

/** Диск в памяти. broken — портит принятый файл. */
function fakeDisk(names, { broken = false } = {}) {
  const files = new Map(names.map((name) => [name, Buffer.from(name)]));
  const nameOf = (url) => url.searchParams.get('path')?.split('/').pop();
  const fetchImpl = async (address, { method = 'GET', body } = {}) => {
    const url = new URL(address);
    if (url.hostname === 'store.test') {
      if (method === 'PUT') files.set(decodeURIComponent(url.pathname.slice(1)), broken ? Buffer.from('x') : body);
      return new Response(method === 'PUT' ? null : files.get(decodeURIComponent(url.pathname.slice(1))), { status: method === 'PUT' ? 201 : 200 });
    }
    const name = nameOf(url);
    if (/\/(upload|download)$/.test(url.pathname)) return Response.json({ href: `https://store.test/${encodeURIComponent(name)}` });
    if (method === 'PUT') return Response.json({ message: 'уже есть' }, { status: 409 });
    if (method === 'DELETE') {
      files.delete(name);
      return new Response(null, { status: 204 });
    }
    if (files.has(name)) return Response.json({ md5: createHash('md5').update(files.get(name)).digest('hex') });
    return Response.json({ _embedded: { items: [...files.keys()].map((item) => ({ name: item })) } });
  };
  return { files, fetchImpl };
}

test('хранится четырнадцать копий, чужие файлы в папке не трогаем', async () => {
  const { files, fetchImpl } = fakeDisk([...Array.from({ length: KEEP + 1 }, (_, n) => day(n + 1)), 'отпуск.jpg']);
  assert.deepEqual(await putBackup('T', day(20), Buffer.from('новая'), fetchImpl), { removed: 2 });
  assert.equal(files.size, KEEP + 1);
  assert.ok(files.has('отпуск.jpg') && files.has(day(20)) && files.has(day(3)));
  assert.ok(!files.has(day(1)) && !files.has(day(2)));
  assert.equal(String((await getLatestBackup('T', fetchImpl)).data), 'новая');
});

test('испорченная при отправке копия не вытесняет старые', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { files, fetchImpl } = fakeDisk(Array.from({ length: KEEP + 1 }, (_, n) => day(n + 1)), { broken: true });
  const result = assert.rejects(putBackup('T', day(20), Buffer.from('новая'), fetchImpl), /не совпала/);
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(3000);
  }
  await result;
  assert.ok(files.has(day(1)));
  await assert.rejects(putBackup('T', day(21), Buffer.alloc(0), fetchImpl), /пустая/);
  await assert.rejects(putBackup('T', '../чужое', Buffer.from('x'), fetchImpl), /образцу/);
});
