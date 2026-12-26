import { describeClues, fromFileName } from './books';
import { fileKey, library, tidyTitle } from './library';
import { mayScan } from './scan';
import { fileUrl, isNative, native } from './native';
import { Store } from './store';
import type { DocMeta } from './types';
import type { Chosen } from './waiting';

/** Looks through the files of a folder, or of the whole phone, and tells which are books. */

export interface Candidate extends Chosen {
  id: string;
  /** Folder where it is, to tell copies apart. */
  folder: string;
  picture?: string;
}

interface Source { name: string; folder: string; size: number; path?: string; open: () => Promise<File> }

export interface Hunt {
  state: 'idle' | 'looking' | 'done';
  done: number;
  total: number;
  list: Candidate[];
  owned: number;
  bad: number;
  chosen: Set<string>;
}
const EMPTY: Hunt = { state: 'idle', done: 0, total: 0, list: [], owned: 0, bad: 0, chosen: new Set() };
export const hunt = new Store<Hunt>(EMPTY);

const TYPES = /\.(pdf|epub)$/i;
/** Larger files are scans or magazines, and opening them could leave a phone without memory. */
const HUGE = 250e6;
const LARGE = 30e6;
let turn = 0;

export function forget() {
  turn++;
  for (const c of hunt.get().list) if (c.picture) URL.revokeObjectURL(c.picture);
  hunt.set({ ...EMPTY, chosen: new Set() });
}

async function look(s: Source): Promise<Pick<Candidate, 'card' | 'cover' | 'picture' | 'lang' | 'scan'>> {
  const file = await s.open();
  const data = await file.arrayBuffer();
  const pdf = /\.pdf$/i.test(s.name);
  const p = pdf ? await (await import('./parse/pdf')).peekPdf(data) : await (await import('./parse/epub')).peekEpub(data);
  const scan = 'scan' in p && p.scan;
  const [byName] = fromFileName(s.name);
  const c = describeClues({
    kind: pdf ? 'pdf' : 'epub',
    title: p.title ?? s.name,
    author: p.author,
    // A page of a book has about this many letters. Those without any text are scans.
    chars: pdf ? (p.facts.pages ?? 0) * 1700 : 200000,
    front: p.front,
    headings: p.front.split('\n').filter((l) => l.length < 60),
    facts: p.facts,
  });
  return {
    card: { ...c, title: tidyTitle(p.title ?? (byName.author ? `${byName.author} - ${byName.title}` : byName.title)), author: p.author, named: !p.title || undefined },
    lang: p.lang,
    scan,
    cover: p.cover,
    picture: p.cover && URL.createObjectURL(p.cover),
  };
}

async function start(sources: Source[]) {
  forget();
  const mine = turn;
  const have = new Set(library.get().docs.map((d: DocMeta) => d.file));
  const seen = new Set<string>();
  let huge = 0;
  const fresh = sources.filter((s) => {
    const k = fileKey(s);
    if (have.has(k) || seen.has(k) || !s.size) return false;
    if (s.size > HUGE) return void huge++;
    seen.add(k);
    return true;
  }).sort((a, b) => Number(a.size > LARGE) - Number(b.size > LARGE));
  hunt.set({ state: 'looking', bad: huge, total: fresh.length, owned: sources.filter((s) => have.has(fileKey(s))).length });
  let next = 0;
  // Two at a time, except for the large ones, which need the memory for themselves.
  const worker = async (large: boolean) => {
    while (next < fresh.length && mine === turn && (large || fresh[next].size <= LARGE)) {
      const s = fresh[next++];
      const c = await look(s).catch(() => null);
      if (mine !== turn) return;
      hunt.set((h) => {
        if (!c) return { done: h.done + 1, bad: h.bad + 1 };
        const id = fileKey(s);
        return { done: h.done + 1, list: [...h.list, { ...c, ...s, id }], chosen: c.card.form === 'book' && (!c.scan || mayScan()) ? new Set([...h.chosen, id]) : h.chosen };
      });
    }
  };
  await Promise.all([worker(false), worker(false)]);
  await worker(true);
  if (mine === turn) hunt.set({ state: 'done' });
}

/** From the browser: a folder that the person has chosen. */
export const lookInFiles = (files: File[]) =>
  start(files.filter((f) => TYPES.test(f.name)).map((f) => ({ name: f.name, size: f.size, folder: f.webkitRelativePath.split('/').slice(0, -1).join('/'), open: async () => f })));

/** From the Android app: everything on the phone, once it has permission. False if it does not. */
export async function lookInPhone(ask: boolean): Promise<boolean> {
  if (!isNative) return false;
  const { granted } = await native.storage({ ask });
  if (!granted) return false;
  const { files } = await native.findBooks();
  await start(
    files.map((f) => ({
      name: f.name,
      size: f.size,
      folder: f.folder,
      path: f.path,
      open: async () => {
        const r = await fetch(fileUrl(f.path));
        if (!r.ok) throw new Error(String(r.status));
        return new File([await r.blob()], f.name, { type: /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/epub+zip' });
      },
    })),
  );
  return true;
}

export const canLookInFolder = () => !isNative && 'webkitdirectory' in HTMLInputElement.prototype;
