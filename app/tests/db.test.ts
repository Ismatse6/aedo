import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { expect, test } from 'vitest';
import { allDocs, audioUsage, clearAudio, getClip, putClip, trimAudio, type AudioClip } from '../src/lib/db';

const clip = (key: string, usedAt: number, keep: 0 | 1 = 0): AudioClip => ({ key, doc: 'd', data: new ArrayBuffer(100), mime: 'audio/mpeg', duration: 1, size: 100, usedAt, keep });

test('una biblioteca de la versión anterior se conserva', async () => {
  const old = await openDB('aedo', 1, {
    upgrade(d) {
      for (const n of ['docs', 'content', 'files', 'covers']) d.createObjectStore(n, { keyPath: 'id' });
      const a = d.createObjectStore('audio', { keyPath: 'key' });
      a.createIndex('doc', 'doc');
      a.createIndex('usedAt', 'usedAt');
    },
  });
  await old.put('docs', { id: 'a', title: 'La Odisea' });
  await old.put('audio', clip('viejo', 1));
  old.close();
  expect((await allDocs()).map((d) => d.title)).toEqual(['La Odisea']);
  expect(await audioUsage()).toBe(100);
});

test('la limpieza borra lo más antiguo y respeta lo guardado para escuchar sin conexión', async () => {
  await putClip(clip('guardado', 2, 1));
  for (let i = 3; i < 12; i++) await putClip(clip(`c${i}`, i));
  await trimAudio(1000); // 10 loose clips of 100: it fits
  expect(await audioUsage()).toBe(1000); // what was downloaded on purpose is not counted
  await trimAudio(500); // goes down to 80 % of the limit
  expect(await audioUsage()).toBe(400);
  expect(await getClip('guardado')).toBeDefined();
  expect(await getClip('viejo')).toBeUndefined();
  expect(await getClip('c7')).toBeUndefined();
  expect(await getClip('c8')).toBeDefined();
});

test('borrar el audio reciente no toca las descargas, y oír una frase no la suelta', async () => {
  // Heard while it was being downloaded: the loose copy arrives later.
  await putClip(clip('guardado', 50, 0));
  expect((await getClip('guardado'))?.keep).toBe(1);
  await clearAudio();
  expect(await audioUsage()).toBe(0);
  expect(await getClip('guardado')).toBeDefined();
});
