import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { Store } from './store';
import type { Carried } from './server';
import type { Cast, DocContent, DocMeta, Note } from './types';

export interface AudioClip {
  key: string;
  doc: string;
  /** Raw bytes: older versions of Safari lose Blobs stored in IndexedDB. */
  data: ArrayBuffer;
  mime: string;
  duration: number;
  /** Silence added at the end, in seconds. */
  pause?: number;
  size: number;
  usedAt: number;
  /** Prepared on purpose for listening offline: the automatic clean-up leaves it alone. */
  keep: 0 | 1;
}

/** What there is of a chapter in another language. The title of the chapter is the block -1. */
export interface Translated {
  key: string;
  doc: string;
  to: string;
  chapter: number;
  blocks: Record<number, string>;
}

/** What a server and this device have told each other: up to when, and how each document was then. */
export interface Synced {
  id: string;
  group: string;
  since: number;
  at: number;
  has: Record<string, [stop: number, marks: string, notes: string, gone: string]>;
  /** The person of the family who used this device then. */
  who?: { id: string; name: string };
  /** It has been on some time, although it may not be now. */
  once?: boolean;
}
/** What is still to be told to a server of books that are no longer here. It goes with the rest, under a name that no server has. */
const late = (server: string) => `late:${server}`;
export type Late = Record<string, { title: string; what: Carried; /** Whose it is, in a family. */ of?: string }>;

interface Schema extends DBSchema {
  docs: { key: string; value: DocMeta };
  content: { key: string; value: DocContent };
  files: { key: string; value: { id: string; data: ArrayBuffer; mime: string } };
  covers: { key: string; value: { id: string; data: ArrayBuffer; mime: string } };
  audio: { key: string; value: AudioClip; indexes: { doc: string; usedAt: number; use: [number, number, number] } };
  notes: { key: string; value: Note };
  texts: { key: string; value: Translated; indexes: { doc: string } };
  casts: { key: string; value: Cast; indexes: { doc: string } };
  synced: { key: string; value: Synced | { id: string; late: Late } };
}

let db: Promise<IDBPDatabase<Schema>> | undefined;
const open = () =>
  (db ??= openDB<Schema>('aedo', 6, {
    upgrade(d, from, _to, tx) {
      if (from < 1) {
        d.createObjectStore('docs', { keyPath: 'id' });
        d.createObjectStore('content', { keyPath: 'id' });
        d.createObjectStore('files', { keyPath: 'id' });
        d.createObjectStore('covers', { keyPath: 'id' });
        const a = d.createObjectStore('audio', { keyPath: 'key' });
        a.createIndex('doc', 'doc');
        a.createIndex('usedAt', 'usedAt');
      }
      // Holds what the clean-up needs, so that it does not have to read hundreds of megabytes of audio.
      if (from < 2) tx.objectStore('audio').createIndex('use', ['keep', 'usedAt', 'size']);
      if (from < 3) d.createObjectStore('notes', { keyPath: 'id' });
      if (from < 4) d.createObjectStore('texts', { keyPath: 'key' }).createIndex('doc', 'doc');
      if (from < 5) d.createObjectStore('casts', { keyPath: 'key' }).createIndex('doc', 'doc');
      if (from < 6) d.createObjectStore('synced', { keyPath: 'id' });
    },
    // A newer version in another tab needs this one to let go.
    blocking() {
      void db?.then((d) => d.close());
      db = undefined;
    },
  }));

export const getSynced = async (server: string) => (await (await open()).get('synced', server)) as Synced | undefined;
export async function changeSynced(server: string, change: (s: Synced) => Synced) {
  const tx = (await open()).transaction('synced', 'readwrite');
  const old = (await tx.store.get(server)) as Synced | undefined;
  await Promise.all([old && tx.store.put(change(old)), tx.done]);
}
export const getLate = async (server: string) => ((await (await open()).get('synced', late(server))) as { late: Late } | undefined)?.late ?? {};
export async function changeLate(server: string, change: (l: Late) => Late) {
  const tx = (await open()).transaction('synced', 'readwrite');
  const old = (await tx.store.get(late(server))) as { late: Late } | undefined;
  await Promise.all([tx.store.put({ id: late(server), late: change(old?.late ?? {}) }), tx.done]);
}
export const putSynced = async (s: Synced) => void (await (await open()).put('synced', s));

export const allNotes = async () => (await open()).getAll('notes');
export async function putNotes(list: Note[]) {
  const tx = (await open()).transaction('notes', 'readwrite');
  await Promise.all([...list.map((n) => tx.store.put(n)), tx.done]);
}
/** Some go in and others out, or nothing changes. */
export async function changeNotes(put: Note[], drop: string[]) {
  const tx = (await open()).transaction('notes', 'readwrite');
  await Promise.all([...drop.map((id) => tx.store.delete(id)), ...put.map((n) => tx.store.put(n)), tx.done]);
}
export async function deleteNotes(ids: string[]) {
  const tx = (await open()).transaction('notes', 'readwrite');
  await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
}

export const getTexts = async (doc: string, to: string) => (await (await open()).getAllFromIndex('texts', 'doc', doc)).filter((x) => x.to === to);
/** False when the document is no longer here: what was on its way would stay for ever. */
export async function putTexts(doc: string, to: string, list: [number, number, string][]): Promise<boolean> {
  const tx = (await open()).transaction(['docs', 'texts'], 'readwrite');
  const store = tx.objectStore('texts');
  if (!(await tx.objectStore('docs').getKey(doc))) return false;
  for (const chapter of new Set(list.map((x) => x[0]))) {
    const key = `${doc}:${to}:${chapter}`;
    const blocks = { ...(await store.get(key))?.blocks };
    for (const [c, b, text] of list) if (c === chapter) blocks[b] = text;
    await store.put({ key, doc, to, chapter, blocks });
  }
  await tx.done;
  return true;
}
/** All its translations, to be able to put them back. */
export const allTexts = async (doc: string) => (await open()).getAllFromIndex('texts', 'doc', doc);
export async function restoreTexts(list: Translated[]) {
  const tx = (await open()).transaction('texts', 'readwrite');
  await Promise.all([...list.map((x) => tx.store.put(x)), tx.done]);
}

export const getCast = async (key: string) => (await open()).get('casts', key);
/** False when the document is no longer here. */
export async function putCast(c: Cast): Promise<boolean> {
  const tx = (await open()).transaction(['docs', 'casts'], 'readwrite');
  if (!(await tx.objectStore('docs').getKey(c.doc))) return false;
  await Promise.all([tx.objectStore('casts').put(c), tx.done]);
  return true;
}
export const allCasts = async (doc: string) => (await open()).getAllFromIndex('casts', 'doc', doc);
export async function restoreCasts(list: Cast[]) {
  const tx = (await open()).transaction('casts', 'readwrite');
  await Promise.all([...list.map((x) => tx.store.put(x)), tx.done]);
}

export const allDocs = async () => (await open()).getAll('docs');
/** All that there is of a document, at one and the same moment: it may be changing. `hurt`: something of it can no longer be read. */
export async function whole(id: string) {
  const db = await open();
  try {
    const tx = db.transaction(['docs', 'content', 'files', 'covers', 'texts', 'casts']);
    const [meta, content, file, cover, texts, casts] = await Promise.all([
      tx.objectStore('docs').get(id), tx.objectStore('content').get(id), tx.objectStore('files').get(id), tx.objectStore('covers').get(id), tx.objectStore('texts').index('doc').getAll(id), tx.objectStore('casts').index('doc').getAll(id),
    ]);
    return { meta, content, file, cover, texts, casts, hurt: false };
  } catch (e) {
    console.error(e);
    // What is damaged must not take the rest with it.
    const or = <T, U>(x: Promise<T>, no: U) => x.catch(() => no);
    const [meta, content, file, cover, texts, casts] = await Promise.all([
      db.get('docs', id), or(db.get('content', id), undefined), or(db.get('files', id), undefined), or(db.get('covers', id), undefined), or(db.getAllFromIndex('texts', 'doc', id), []), or(db.getAllFromIndex('casts', 'doc', id), []),
    ]);
    return { meta, content, file, cover, texts, casts, hurt: true };
  }
}
export const getContent = async (id: string) => (await open()).get('content', id);
export const putContent = async (c: DocContent) => void (await (await open()).put('content', c));
export const getFile = async (id: string) => (await open()).get('files', id);
export const getCover = async (id: string) => (await open()).get('covers', id);
export const coverStored = new Store<{ id: string }>({ id: '' });
export async function putCover(id: string, b: Blob) {
  const data = await b.arrayBuffer();
  await (await open()).put('covers', { id, data, mime: b.type });
  coverStored.set({ id });
}
export const putDoc = async (d: DocMeta) => void (await (await open()).put('docs', d));

export async function addDoc(meta: DocMeta, content: DocContent, file?: Blob, cover?: Blob) {
  // Read the blobs first: a transaction closes itself while waiting for anything else.
  const f = file && { id: meta.id, data: await file.arrayBuffer(), mime: file.type };
  const c = cover && { id: meta.id, data: await cover.arrayBuffer(), mime: cover.type };
  const tx = (await open()).transaction(['docs', 'content', 'files', 'covers'], 'readwrite');
  await Promise.all([
    tx.objectStore('docs').put(meta),
    tx.objectStore('content').put(content),
    f && tx.objectStore('files').put(f),
    c && tx.objectStore('covers').put(c),
    tx.done,
  ]);
  if (c) coverStored.set({ id: meta.id });
}

/** A document that is not read yet: only its card, and the file when there is no other way back to it. */
export async function addWaiting(list: { meta: DocMeta; cover?: Blob; file?: Blob }[]) {
  const rows = await Promise.all(list.map(async (x) => ({ ...x, cover: x.cover && { id: x.meta.id, data: await x.cover.arrayBuffer(), mime: x.cover.type }, file: x.file && { id: x.meta.id, data: await x.file.arrayBuffer(), mime: x.file.type } })));
  const tx = (await open()).transaction(['docs', 'files', 'covers'], 'readwrite');
  await Promise.all([
    ...rows.flatMap((r) => [tx.objectStore('docs').put(r.meta), r.cover && tx.objectStore('covers').put(r.cover), r.file && tx.objectStore('files').put(r.file)]),
    tx.done,
  ]);
}
export async function putFile(id: string, b: Blob) {
  const data = await b.arrayBuffer();
  await (await open()).put('files', { id, data, mime: b.type });
  return data;
}
export const dropFile = async (id: string) => (await open()).delete('files', id);

export async function deleteDoc(id: string) {
  const d = await open();
  const tx = d.transaction(['docs', 'content', 'files', 'covers', 'audio', 'texts', 'casts'], 'readwrite');
  const [keys, texts, casts] = await Promise.all([tx.objectStore('audio').index('doc').getAllKeys(id), tx.objectStore('texts').index('doc').getAllKeys(id), tx.objectStore('casts').index('doc').getAllKeys(id)]);
  await Promise.all([
    tx.objectStore('docs').delete(id),
    tx.objectStore('content').delete(id),
    tx.objectStore('files').delete(id),
    tx.objectStore('covers').delete(id),
    ...keys.map((k) => tx.objectStore('audio').delete(k)),
    ...texts.map((k) => tx.objectStore('texts').delete(k)),
    ...casts.map((k) => tx.objectStore('casts').delete(k)),
    tx.done,
  ]);
}

export const getClip = async (key: string) => (await open()).get('audio', key);
export const hasClip = async (key: string) => (await (await open()).getKey('audio', key)) !== undefined;
export async function putClip(c: AudioClip) {
  const tx = (await open()).transaction('audio', 'readwrite');
  // It may have been downloaded on purpose while it was being asked for to be heard.
  const old = c.keep ? undefined : await tx.store.get(c.key);
  await Promise.all([tx.store.put(old?.keep ? { ...c, keep: 1 } : c), tx.done]);
}

export async function putClips(list: AudioClip[]) {
  const tx = (await open()).transaction('audio', 'readwrite');
  await Promise.all([...list.map((c) => tx.store.put(c)), tx.done]);
}
/** Says how much there was in them. */
export async function dropClips(keys: string[]): Promise<{ seconds: number; size: number }> {
  const tx = (await open()).transaction('audio', 'readwrite');
  const gone = { seconds: 0, size: 0 };
  // One at a time: each one comes with its audio.
  for (const k of keys) {
    const c = await tx.store.get(k);
    if (!c) continue;
    gone.seconds += c.duration;
    gone.size += c.size;
    await tx.store.delete(k);
  }
  await tx.done;
  return gone;
}
/** The sentences of a document that are here, and which of them were downloaded on purpose. */
export async function clipKeys(doc: string): Promise<{ all: Set<string>; kept: Set<string> }> {
  const s = (await open()).transaction('audio').store;
  const [all, kept] = await Promise.all([s.index('doc').getAllKeys(doc), s.index('use').getAllKeys(IDBKeyRange.bound([1], [2]))]);
  return { all: new Set(all), kept: new Set(kept.filter((k) => k.startsWith(`${doc}:`))) };
}

/** Bytes of audio on this device, without what was downloaded on purpose. */
export async function audioUsage(): Promise<number> {
  let total = 0;
  for (let c = await (await open()).transaction('audio').store.index('use').openKeyCursor(IDBKeyRange.bound([0], [1], false, true)); c; c = await c.continue()) total += c.key[2];
  return total;
}

/** Of one document, all of it. Of every document, only what was not downloaded on purpose. */
export async function clearAudio(doc?: string) {
  const tx = (await open()).transaction('audio', 'readwrite');
  const keys = doc ? await tx.store.index('doc').getAllKeys(doc) : await tx.store.index('use').getAllKeys(IDBKeyRange.bound([0], [1], false, true));
  for (const k of keys) void tx.store.delete(k);
  await tx.done;
}

/** Keeps the automatic cache below a limit, dropping what has not been heard for longest. */
export async function trimAudio(maxBytes: number) {
  const d = await open();
  const clips: { key: string; size: number }[] = [];
  let total = 0;
  // Only what was not saved on purpose, oldest first.
  const loose = IDBKeyRange.bound([0], [1], false, true);
  for (let c = await d.transaction('audio').store.index('use').openKeyCursor(loose); c; c = await c.continue()) {
    total += c.key[2];
    clips.push({ key: c.primaryKey, size: c.key[2] });
  }
  if (total <= maxBytes) return;
  const tx = d.transaction('audio', 'readwrite');
  for (const c of clips) {
    if (total <= maxBytes * 0.8) break;
    void tx.store.delete(c.key);
    total -= c.size;
  }
  await tx.done;
}
