import type { DocKind, DocMeta } from './types';
import { addWaiting, deleteDoc, dropFile, getFile, putDoc } from './db';
import { uiLang } from './i18n';
import { baseLang } from './lang';
import { digest, fileKey, keepSafe, library, newId, write } from './library';
import { fileUrl } from './native';
import { ParseError, parseFile } from './parse';
import { mayScan, pageReader } from './scan';
import { ServerError } from './server';
import { sendAll, shareTo } from './shared';
import { Store } from './store';

/**
 * Books chosen from the device enter the library at once, with their cover, and are read one by one
 * afterwards. What is left goes on the next time the app opens, and what cannot be read says why.
 */

export interface Chosen {
  name: string;
  size: number;
  /** On a phone, where the file is. */
  path?: string;
  open: () => Promise<File>;
  cover?: Blob;
  lang?: string;
  scan?: boolean;
  card: Pick<DocMeta, 'title' | 'author' | 'form' | 'year' | 'publisher' | 'isbn' | 'genres' | 'pages' | 'named'>;
}

/** The document being read, and how far. */
export const reading = new Store<{ id: string; progress: number; stage?: 'reader' | 'scan' }>({ id: '', progress: 0 });

const kindOf = (name: string): DocKind => (/\.pdf$/i.test(name) ? 'pdf' : 'epub');

/** Returns how many entered the library. */
export async function addChosen(list: Chosen[]): Promise<number> {
  let added = 0;
  const share = shareTo();
  const now = Date.now();
  // A phone only writes the cards, so all of them fit in one go. A browser also has to keep each file.
  const step = list[0]?.path ? 40 : 1;
  for (let i = 0; i < list.length; i += step) {
    const rows = await Promise.all(list.slice(i, i + step).map(async (c, k) => {
      const meta: DocMeta = {
        ...c.card, id: newId(), kind: kindOf(c.name), lang: baseLang(c.lang || uiLang()), addedAt: now + i + k,
        // Until it is read, the usual length of a page.
        chars: (c.card.pages ?? 230) * 1700, chapterOffsets: [0], position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: false, ...share,
        file: fileKey(c), waiting: { path: c.path, ...(c.scan && { why: 'scanned' }) },
      };
      return { meta, cover: c.cover, file: c.path ? undefined : await c.open() };
    }));
    await addWaiting(rows);
    library.set((l) => ({ docs: [...l.docs, ...rows.map((r) => r.meta)] }));
    added += rows.length;
  }
  keepSafe();
  void import('./enrich').then((m) => m.enrich());
  void read();
  return added;
}

const find = (id: string) => library.get().docs.find((d) => d.id === id);

async function change(id: string, f: (d: DocMeta) => DocMeta) {
  const d = find(id);
  if (!d) return;
  const next = f(d);
  library.set((l) => ({ docs: l.docs.map((x) => (x.id === id ? next : x)) }));
  await putDoc(next);
}
const mark = (id: string, w: Partial<NonNullable<DocMeta['waiting']>>) => change(id, (d) => (d.waiting ? { ...d, waiting: { ...d.waiting, ...w } } : d));

async function fileOf(d: DocMeta): Promise<File> {
  const name = d.file?.split('|')[0] ?? d.title;
  const type = d.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip';
  if (d.waiting!.path) {
    const r = await fetch(fileUrl(d.waiting!.path)).catch(() => null);
    if (!r?.ok) throw new ParseError('gone');
    return new File([await r.blob()], name, { type });
  }
  const f = await getFile(d.id);
  if (!f) throw new ParseError('gone');
  return new File([f.data], name, { type });
}

async function one(d: DocMeta, scan: boolean) {
  const { id } = d;
  const ctl = new AbortController();
  // Deleted while it was being read: there is no point in going on.
  const off = library.subscribe(() => find(id) || ctl.abort());
  try {
    const file = await fileOf(d);
    const { kind, doc } = await parseFile(
      file,
      (progress) => { ctl.signal.throwIfAborted(); reading.set({ progress }); },
      scan ? () => pageReader(ctl.signal, (installing) => reading.set({ stage: installing ? 'reader' : 'scan', progress: 0 })) : undefined,
    );
    const { card, chapters } = digest(doc, kind, file);
    const now = find(id);
    // A copy that was being restored may have brought its text already.
    if (!now?.waiting) return;
    const own = new Set(now.own ?? []);
    const { waiting: _, ...rest } = now;
    // What the person or the catalogue has already put on the card stays.
    const kept = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as typeof rest;
    const title = now.named && !own.has('title') && !card.named ? { title: card.title, named: undefined } : {};
    const meta = await write(
      { ...card, ...kept, ...title, kind, lang: card.lang, chars: card.chars, chapterOffsets: card.chapterOffsets, hasOriginal: card.hasOriginal, ...(!own.has('form') && !now.work && { form: card.form }) },
      chapters, file, doc.cover,
    );
    // The catalogue may have answered in the meantime.
    const late = find(id);
    if (!late) return void (await deleteDoc(id));
    for (const k of Object.keys(late) as (keyof DocMeta)[]) if (k !== 'waiting' && late[k] !== now[k]) Object.assign(meta, { [k]: late[k] });
    await putDoc(meta);
    if (!meta.hasOriginal && !d.waiting!.path) await dropFile(id);
    library.set((l) => ({ docs: l.docs.map((x) => (x.id === id ? meta : x)) }));
    if (meta.share) void sendAll();
  } finally {
    off();
  }
}

let busy = false;
/** Someone is in front of it: it goes first, and if it is a scan this is the time to read its pages. */
let asked = '';

export async function read(id = ''): Promise<void> {
  if (id) {
    asked = id;
    await mark(id, { why: undefined, tries: 0 });
  }
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const left = library.get().docs.filter((d) => d.waiting && !d.waiting.why).sort((a, b) => a.addedAt - b.addedAt);
      const d = left.find((x) => x.id === asked) ?? left[0];
      if (!d) break;
      const tries = d.waiting!.tries ?? 0;
      // Twice it took the whole app down, so it is not opened again unless it is asked for.
      if (tries >= 2) {
        await mark(d.id, { why: 'heavy' });
        continue;
      }
      reading.set({ id: d.id, progress: 0, stage: undefined });
      await mark(d.id, { tries: tries + 1 });
      try {
        await one(d, d.id === asked && mayScan());
        if (asked === d.id) asked = '';
      } catch (e) {
        if (asked === d.id) asked = '';
        if (!find(d.id)) continue;
        if (!(e instanceof ParseError || e instanceof ServerError)) console.error(e);
        await mark(d.id, { tries: 0, why: e instanceof ParseError ? e.problem : e instanceof ServerError ? 'server' : (e as Error).name === 'QuotaExceededError' ? 'storage' : 'broken' });
      }
    }
  } catch {
    // The library cannot be written. It goes on the next time the app opens.
  } finally {
    busy = false;
    reading.set({ id: '', progress: 0, stage: undefined });
  }
}

// Closing the app halfway is not the fault of the book.
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    const { id } = reading.get();
    if (id) void mark(id, { tries: document.hidden ? 0 : 1 }).catch(() => {});
  });
