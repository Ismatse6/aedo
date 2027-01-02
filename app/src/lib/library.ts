import { describe } from './books';
import { addDoc, addWaiting, allCasts, allDocs, allNotes, allTexts, deleteDoc, deleteNotes, getContent, getFile, getCover, restoreCasts, restoreTexts } from './db';
import { t, uiLang } from './i18n';
import { baseLang, detectLang } from './lang';
import { decodeText, isPhoto, parseFile, ParseError, parseText } from './parse';
import { parseHtml } from './parse/html';
import { upgrade } from './marks';
import { notes, notesOf, restoreNotes, startNotes } from './notes';
import { mayScan, pageReader } from './scan';
import { divideHuge } from './segment';
import { extract, ServerError } from './server';
import { activeServer, settings } from './settings';
import { startFamily } from './family';
import { sendAll, shareTo, startShelf, type Going } from './shared';
import { Store } from './store';
import type { DocKind, DocMeta, ParsedDoc } from './types';

export interface LibraryState {
  docs: DocMeta[];
  loaded: boolean;
  importing: { id: string; name: string; progress: number; stage?: 'reader' | 'scan'; cancel: () => void }[];
}

export const library = new Store<LibraryState>({ docs: [], loaded: false, importing: [] });

export async function loadLibrary() {
  try {
    const [docs, list] = await Promise.all([allDocs(), allNotes()]);
    notes.set({ list });
    library.set({ docs: docs.map(upgrade), loaded: true });
    void import('./enrich').then((m) => m.enrich());
    void import('./waiting').then((m) => m.read());
    void import('./offline').then((m) => m.startSaved());
    void import('./player').then((m) => m.watchFeet());
    setTimeout(() => void import('./recover').then((m) => m.recover()), 8000);
    startShelf();
    startFamily();
    startNotes();
    void import('./sync').then((m) => m.startSync());
  } catch {
    library.set({ loaded: true });
  }
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
  about?: string;
}
export const toasts = new Store<{ list: Toast[] }>({ list: [] });
let n = 0;
/** With `about`, it takes the place of the last one on the same thing. */
export function toast(text: string, tone: Toast['tone'] = 'info', action?: Toast['action'], about?: string) {
  const id = ++n;
  // The same notice again takes the place of the first one.
  toasts.set((s) => ({ list: [...s.list.filter((x) => x.text !== text && (!about || x.about !== about)).slice(-2), { id, text, tone, action, about }] }));
  setTimeout(() => toasts.set((s) => ({ list: s.list.filter((x) => x.id !== id) })), tone === 'error' ? 9000 : action ? 7000 : 3500);
}

/** randomUUID is missing on plain http pages, which is how the home server is opened. */
export const newId = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Laws and articles often end their title with a full stop, which looks odd on a cover. */
export const tidyTitle = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/(\p{L}{5,})\.$/u, '$1').slice(0, 300);

/** Enough to know that a file is already in the library. */
export const fileKey = (f: { name: string; size: number }) => `${f.name}|${f.size}`;

/** The card and the text of a document that has just been read. */
export function digest(doc: ParsedDoc, kind: DocKind, file?: Blob) {
  const offsets: number[] = [];
  let chars = 0;
  for (const c of doc.chapters) {
    offsets.push(chars);
    for (const b of c.blocks) chars += b.text.length;
  }
  if (!chars) throw new ParseError('empty');
  // The language declared by a file is often wrong: trust the text itself first.
  const middle = doc.chapters[doc.chapters.length >> 1].blocks.map((b) => b.text).join(' ');
  const declared = doc.lang ? baseLang(doc.lang) : undefined;
  const lang = detectLang(middle.length > 200 ? middle : doc.chapters.flatMap((c) => c.blocks.map((b) => b.text)).join(' ').slice(0, 20000), declared ?? uiLang());
  const card = {
    title: tidyTitle(doc.title), author: doc.author?.slice(0, 200), kind, lang, chars, chapterOffsets: offsets, hasOriginal: !!file && kind === 'pdf',
    ...describe(doc, kind, chars), named: doc.named || (file instanceof File && tidyTitle(file.name.replace(/\.[a-z0-9]+$/i, '').replace(/_+/g, ' ')) === tidyTitle(doc.title)) || undefined, noted: true,
  };
  return { card, chapters: doc.chapters.map((c) => ({ ...c, blocks: divideHuge(c.blocks, lang) })) };
}

/** Writes a document. On a phone short of space the text is worth more than the copy of the pages. */
export async function write(meta: DocMeta, chapters: ParsedDoc['chapters'], file?: Blob, cover?: Blob): Promise<DocMeta> {
  const content = { id: meta.id, chapters };
  try {
    await addDoc(meta, content, meta.hasOriginal ? file : undefined, cover);
    return meta;
  } catch (e) {
    if (!meta.hasOriginal || (e as Error).name !== 'QuotaExceededError') throw e;
    const light = { ...meta, hasOriginal: false };
    await addDoc(light, content, undefined, cover);
    return light;
  }
}

/** `share` is the server it is also for. */
export async function store(doc: ParsedDoc, kind: DocKind, file?: Blob, source?: string, share?: Going): Promise<DocMeta> {
  const { card, chapters } = digest(doc, kind, file);
  const { known, countFeet } = await import('./recover');
  const old = file && (await known(kind, card.chars, chapters));
  if (old) {
    const notes = countFeet(chapters);
    toast(t(notes ? 'footFound' : 'footNone', { t: old.title, n: notes }), 'info');
    return old;
  }
  const meta = await write(
    { ...card, id: newId(), addedAt: Date.now(), position: { chapter: 0, segment: 0 }, progress: 0, source, ...share, file: file instanceof File ? fileKey(file) : undefined },
    chapters, file, doc.cover,
  );
  library.set((l) => ({ docs: [...l.docs, meta] }));
  void import('./enrich').then((m) => m.enrich());
  if (share) void sendAll();
  keepSafe();
  return meta;
}

/** Ask the browser not to delete the library when it runs short of space. */
export const keepSafe = () => void navigator.storage?.persist?.().catch(() => false);

type Importing = LibraryState['importing'][number];

/** Follows one document while it is read, with a card in the library that can be cancelled. */
async function importing(name: string, work: (set: (o: Partial<Importing>) => void, signal: AbortSignal) => Promise<DocMeta>): Promise<DocMeta | null> {
  const id = newId();
  const ctl = new AbortController();
  const set = (o: Partial<Importing>) => library.set((l) => ({ importing: l.importing.map((i) => (i.id === id ? { ...i, ...o } : i)) }));
  library.set((l) => ({ importing: [...l.importing, { id, name, progress: 0, cancel: () => ctl.abort() }] }));
  try {
    return await work(set, ctl.signal);
  } catch (e) {
    if (ctl.signal.aborted) return null;
    const quota = (e as Error).name === 'QuotaExceededError';
    if (e instanceof ServerError) toast(t('scanFailed', { n: name, d: e.detail || t(`p_${e.problem}`) }), 'error');
    else {
      if (!(e instanceof ParseError)) console.error(e);
      toast(t(quota ? 'err_storage' : `err_${e instanceof ParseError ? e.problem : 'broken'}`, { n: name }), 'error');
    }
    return null;
  } finally {
    library.set((l) => ({ importing: l.importing.filter((i) => i.id !== id) }));
  }
}

export async function importFiles(files: File[], share = shareTo()): Promise<DocMeta[]> {
  const scanner = (set: (o: Partial<Importing>) => void, signal: AbortSignal) => () =>
    pageReader(signal, (installing) => set({ stage: installing ? 'reader' : 'scan', progress: 0 }));
  const out: (DocMeta | null)[] = [];
  const docs = files.filter((x) => !isPhoto(x));
  for (const f of docs) {
    out.push(
      await importing(f.name, async (set, signal) => {
        const { kind, doc } = await parseFile(f, (progress) => set({ progress }), mayScan() ? scanner(set, signal) : undefined);
        return store(doc, kind, f, undefined, share);
      }),
    );
  }
  const photos = files.filter(isPhoto);
  if (photos.length) {
    const name = t('photoName', { d: new Intl.DateTimeFormat(uiLang(), { day: 'numeric', month: 'long' }).format(new Date()) });
    out.push(
      await importing(name, async (set, signal) => {
        if (!mayScan()) throw new ParseError('photo');
        const { parsePhotos } = await import('./parse/photo');
        return store(await parsePhotos(photos, name, (progress) => set({ progress }), scanner(set, signal)), 'photo', undefined, undefined, share);
      }),
    );
  }
  return out.filter((d) => d !== null);
}

export const importText = (text: string, title: string) => store(parseText(text, title.trim()), 'text', undefined, undefined, shareTo());

const unpack = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
/** One that has been brought from somewhere else. `name`: of the file. `title`: if it has none inside. `source`: its page there. */
export async function importEpub(b64: string, name: string, title: string, source: string, signal: AbortSignal, share?: Going): Promise<DocMeta> {
  const file = new File([unpack(b64)], name, { type: 'application/epub+zip' });
  const { kind, doc } = await parseFile(file, () => signal.throwIfAborted());
  signal.throwIfAborted();
  return store(doc.named ? { ...doc, title, named: undefined } : doc, kind, file, source, share);
}

export async function importLink(link: string): Promise<DocMeta> {
  const s = activeServer(settings.get());
  if (s?.kind !== 'aedo') throw new ParseError('needs-server');
  const url = /^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`;
  const r = (await extract(s, url)) as { url: string; html?: string; file?: string; name?: string; mime?: string };
  if (r.file) {
    const file = new File([unpack(r.file)], r.name || 'document', { type: r.mime });
    const { kind, doc } = await parseFile(file);
    return store(doc, kind, file, r.url, shareTo());
  }
  return store(await parseHtml(r.html ?? '', new URL(r.url).hostname, true), 'web', undefined, r.url, shareTo());
}

/** Deletes a document and returns how to bring it back while the notice is visible. It fails, and deletes nothing, if what the other devices do not know yet cannot be kept. */
export async function removeDoc(id: string): Promise<() => Promise<void>> {
  const meta = library.get().docs.find((d) => d.id === id);
  const [content, file, cover, texts, casts] = await Promise.all([getContent(id), getFile(id), getCover(id), allTexts(id), allCasts(id)]);
  if (meta?.saved) (await import('./offline')).forget(id);
  if (meta?.tongue) (await import('./tongue')).abandon(id);
  if (casts.length) (await import('./casting')).abandon(id);
  // What was done here and could not be told yet still has to be, although the book is no longer here.
  if (meta && content) await (await import('./sync')).keepLate(meta, content);
  const written = notesOf(id);
  // First from the list: whatever was being written about it would bring it back.
  library.set((l) => ({ docs: l.docs.filter((d) => d.id !== id) }));
  notes.set((s) => ({ list: s.list.filter((n) => n.doc !== id) }));
  await Promise.all([deleteDoc(id), deleteNotes(written.map((n) => n.id))]);
  return async () => {
    if (!meta) return;
    // Its audio is gone for good, but it was wanted.
    if (meta.saved) meta.saved = { ...meta.saved, have: 0, seconds: 0, size: 0, done: undefined };
    const [f, c] = [file, cover].map((x) => x && new Blob([x.data], { type: x.mime }));
    if (content) await addDoc(meta, content, f, c).then(() => Promise.all([restoreTexts(texts), restoreCasts(casts)]));
    else if (meta.waiting) await addWaiting([{ meta, file: f, cover: c }]);
    else return;
    library.set((l) => ({ docs: [...l.docs, meta] }));
    await restoreNotes(written);
    if (meta.waiting) void import('./waiting').then((m) => m.read());
    if (meta.saved) void import('./offline').then((m) => m.resume());
  };
}

export { decodeText };
