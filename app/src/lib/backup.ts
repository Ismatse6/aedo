import { GENRES } from './books';
import { addDoc, addWaiting, allCasts, allDocs, allNotes, allTexts, getContent, getCover, getFile, putCover, putFile, putNotes, restoreCasts, restoreTexts, whole, type Translated } from './db';
import { castKey } from './cast';
import { enrich, update } from './enrich';
import { keepSafe, library, newId } from './library';
import { t } from './i18n';
import { fileUrl } from './native';
import { notes, settle } from './notes';
import { arrive, flush, player, seatAt } from './player';
import { deliver } from './save';
import { clean, DEFAULTS, settings, type Settings } from './settings';
import { borrow, isPrivate } from './shared';
import { after } from './sign';
import { Store } from './store';
import { blend, flat, goneHere, later, placeIn, prepare, printOf } from './sync';
import { readTheme } from './themes';
import { complete } from './recover';
import { footStart } from './segment';
import { contentOf } from './tongue';
import type { Block, Cast, Chapter, DocMeta, Foot, Mark, Note, PdfLine, Place, Stretch, VoiceRef } from './types';
import { ZipReader, ZipWriter } from './zip';

/**
 * The whole library in one file: the books with their covers and the original PDF, the notes, the bookmarks, the
 * translations, the characters and the settings. Not the audio, which is made again, nor the servers: whoever had
 * their keys could get into them.
 */

const APP = 'aedo';
const FORMAT = 1;
interface Index {
  app: string;
  format: number;
  version: string;
  at: number;
  docs: Kept[];
  notes: Note[];
  settings: Partial<Settings>;
}
/** `private`: on its server only its person saw it. Wherever it is brought back, the others must not learn of it either. */
type Kept = DocMeta & { private?: boolean };

/** What only makes sense on the device where it was, or with its keys. */
const KEPT_HERE = ['servers', 'activeServer', 'onboarded', 'lastVoices', 'autoShare', 'shareMine'] as const satisfies (keyof Settings)[];

const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const parse = <T>(b: Uint8Array | undefined) => b && (JSON.parse(new TextDecoder().decode(b)) as T);

type Step = (done: number, of: number) => void;
const stopped = (signal: AbortSignal) => {
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
};

export interface Packed {
  file: Blob;
  /** The books that lack something: as a rule their printed pages, which are only on a server that does not answer. */
  without: string[];
  /** Those of which there is nothing to keep: as a rule, still to be read, and with their file no longer where it was. */
  left: string[];
}
export async function pack(signal: AbortSignal, step: Step): Promise<Packed> {
  // Where one is right now is noted down a moment later.
  flush();
  await prepare(signal);
  stopped(signal);
  const zip = new ZipWriter();
  const docs: Kept[] = [];
  const [without, left]: string[][] = [[], []];
  const all = (await allDocs()).map((d) => [d.id, d.title]);
  for (const [i, [id, title]] of all.entries()) {
    stopped(signal);
    step(i, all.length);
    // As it is now: it may have been read, or deleted, since this began.
    const was = await whole(id).catch((e) => void console.error(e));
    if (!was) {
      left.push(title);
      continue;
    }
    const { meta: d, content, file, cover, texts, casts, hurt } = was;
    if (!d) continue;
    let original = file && { data: new Uint8Array(file.data), mime: file.mime };
    if (!content && d.waiting?.path) {
      // It has not been read yet, and it is only in the files of the phone.
      const b = await fetch(fileUrl(d.waiting.path), { signal }).then((r) => (r.ok ? r.blob() : undefined)).catch(() => undefined);
      stopped(signal);
      if (b) original = { data: new Uint8Array(await b.arrayBuffer()), mime: d.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' };
    }
    if (!content && !(d.waiting && original)) {
      left.push(d.title);
      continue;
    }
    if (!original && d.hasOriginal && content) {
      const b = d.shared && (await borrow(d, signal).catch(() => undefined));
      stopped(signal);
      if (b) original = { data: new Uint8Array(await b.arrayBuffer()), mime: 'application/pdf' };
    }
    if (hurt || (!original && d.hasOriginal && content)) without.push(d.title);
    const { saved: _, share: _s, shareMine: _m, told: _t, came: _c, waiting: _w, ...meta } = d;
    docs.push({ ...meta, ...(!content && { waiting: {} }), ...(isPrivate(d) && { private: true }) });
    if (content) await zip.add(`books/${d.id}.json`, json(content.chapters), true);
    if (cover) await zip.add(`covers/${d.id}.${/^image\/(\w+)$/.exec(cover.mime)?.[1] ?? 'jpeg'}`, new Uint8Array(cover.data));
    if (original) await zip.add(`originals/${d.id}.${original.mime.includes('pdf') ? 'pdf' : 'epub'}`, original.data);
    if (texts.length) await zip.add(`translations/${d.id}.json`, json(texts), true);
    if (casts.length) await zip.add(`characters/${d.id}.json`, json(casts), true);
  }
  const here = new Set(docs.map((d) => d.id));
  const own = Object.fromEntries(Object.entries(settings.get()).filter(([k]) => !(KEPT_HERE as readonly string[]).includes(k))) as Partial<Settings>;
  const index: Index = { app: APP, format: FORMAT, version: __APP_VERSION__, at: Date.now(), docs, notes: (await allNotes()).filter((n) => here.has(n.doc)), settings: own };
  await zip.add('aedo.json', json(index), true);
  stopped(signal);
  step(all.length, all.length);
  return { file: zip.end(), without, left };
}

/** The last stretch is saving it, which on a phone also takes a while. */
export async function save(signal: AbortSignal, step: (share: number) => void, done: string) {
  const { file, ...missing } = await pack(signal, (n, of) => step(of ? (n / of) * 0.9 : 0.9));
  const day = new Intl.DateTimeFormat('sv-SE').format(new Date());
  await deliver(file, `Aedo ${day}`, 'zip', done, (f) => {
    stopped(signal);
    step(0.9 + f * 0.1);
  });
  return missing;
}

// Bringing it back

export class BackupError extends Error {
  constructor(public problem: 'bad' | 'new') {
    super(problem);
  }
}

export interface Opened {
  at: number;
  docs: DocMeta[];
  notes: Note[];
  settings: Partial<Settings>;
  zip: ZipReader;
}

const text = (v: unknown, most = 2000): v is string => typeof v === 'string' && v.length <= most;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** What says which one, or how many. */
const nth = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
/** How far into a paragraph: beyond 1 in a footnote, whose place is after it. */
const share = count;
/** A moment that a date can be made of. */
const when = (v: unknown): v is number => count(v) && v <= 8.64e15;
const KINDS = ['pdf', 'epub', 'docx', 'odt', 'pptx', 'rtf', 'markdown', 'text', 'web', 'html', 'photo'];
const TYPES = ['h1', 'h2', 'h3', 'p', 'quote', 'li', 'code'];
type Raw = Record<string, unknown>;
const thing = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
/** Only what is of the kind that it should be. */
const some = <T>(l: unknown, good: (x: unknown) => T | null | undefined | false): T[] => (Array.isArray(l) ? l.flatMap((x) => { const y = good(x); return y ? [y] : []; }) : []);
const pairs = <T>(o: unknown, good: (x: unknown, k: string) => T | undefined): Record<string, T> =>
  Object.fromEntries(Object.entries(thing(o) ? o : {}).flatMap(([k, v]) => { const x = good(v, k); return x === undefined ? [] : [[k, x] as const]; }));

const place = (p: unknown): Place | undefined =>
  thing(p) && nth(p.chapter) && nth(p.block) && nth(p.from) ? { chapter: p.chapter, block: p.block, from: p.from, ...(nth(p.after) && { after: p.after }), ...(text(p.lang, 20) && share(p.part) && { lang: p.lang, part: p.part }) } : undefined;
function dated(p: unknown): (Place & { at: number }) | undefined {
  const x = place(p);
  return x && when((p as Raw).at) ? { ...x, at: (p as Raw).at as number } : undefined;
}
function mark(m: unknown): Mark | undefined {
  const x = dated(m);
  return x && text((m as Raw).id, 80) ? { ...x, id: (m as Raw).id as string } : undefined;
}
const voice = (v: unknown): VoiceRef | undefined =>
  thing(v) && ['source', 'engine', 'id', 'name', 'lang'].every((k) => text(v[k], 300)) ? (Object.fromEntries(['source', 'engine', 'id', 'name', 'lang'].map((k) => [k, v[k]])) as unknown as VoiceRef) : undefined;

/** What else is known of a document, and of what kind it has to be. */
const MORE = {
  string: ['author', 'print', 'publisher', 'isbn', 'work', 'file'],
  number: ['pages', 'page', 'within'],
  date: ['openedAt', 'finishedAt', 'looked'],
  year: ['year'],
  boolean: ['hasOriginal', 'named', 'favorite', 'noted'],
} as const satisfies Record<string, (keyof DocMeta)[]>;

const IS: Record<keyof typeof MORE, (v: unknown) => boolean> = { string: (v) => text(v), number: count, date: when, year: (v) => Number.isSafeInteger(v) && Math.abs(v as number) < 10000, boolean: (v) => typeof v === 'boolean' };

/** A file may come from anywhere: only what the app knows is taken, and only if it is what it should be. */
function card(d: Kept): DocMeta | null {
  if (!d || !text(d.id, 80) || !text(d.title) || !KINDS.includes(d.kind) || !text(d.lang, 20) || !when(d.addedAt) || !count(d.chars) || !count(d.progress)) return null;
  if (!Array.isArray(d.chapterOffsets) || !d.chapterOffsets.every(nth) || !nth(d.position?.chapter) || !nth(d.position?.segment)) return null;
  const simple = Object.entries(MORE).flatMap(([type, keys]) => keys.filter((k) => IS[type as keyof typeof MORE](d[k])).map((k) => [k, d[k]] as const));
  const lists = (['genres', 'tags', 'own'] as const).flatMap((k) => (Array.isArray(d[k]) ? [[k, d[k].filter((x) => text(x, 200) && (k !== 'genres' || (GENRES as readonly string[]).includes(x)))] as const] : []));
  const { tongue, shared } = d;
  // Only if this device uses that server too.
  const there = thing(shared) && text(shared.id, 80) && settings.get().servers.some((s) => s.id === shared.server);
  const [last, spot, stop, own] = [dated(d.last), place(d.spot), dated(d.stop), voice(d.voice)];
  return {
    ...Object.fromEntries([...simple, ...lists]),
    id: d.id, title: d.title, kind: d.kind, lang: d.lang, addedAt: d.addedAt, chars: d.chars, progress: Math.min(1, d.progress), hasOriginal: d.hasOriginal === true,
    chapterOffsets: d.chapterOffsets, position: { chapter: d.position.chapter, segment: d.position.segment },
    ...(['book', 'paper', 'article', 'document'].includes(d.form!) && { form: d.form }),
    ...(['off', 'other', 'same'].includes(d.feet!) && { feet: d.feet }),
    ...(text(d.source) && /^https?:\/\//i.test(d.source) && { source: d.source }),
    ...(Array.isArray(d.marks) && { marks: some(d.marks, mark) }),
    ...(last && { last }), ...(spot && { spot }), ...(own && { voice: own }),
    ...(stop && { stop: { ...stop, ...(d.stop!.old === true && { old: true }) } }),
    ...(thing(tongue) && text(tongue.to, 20) && { tongue: { to: tongue.to, on: tongue.on === true, ...(voice(tongue.voice) && { voice: voice(tongue.voice) }) } }),
    ...(there && { shared: { server: shared.server, id: shared.id, ...(shared.private === true && { private: true }), ...(text(shared.twin, 80) && { twin: shared.twin }) } }),
    ...((d.hidden === true || (d.private === true && !(there && shared.private === true))) && { hidden: true }),
    ...(d.waiting && { waiting: {} }),
  };
}
/** A paragraph and where it is on the page. What a translation or the voices of the characters add to it is made again. */
function block(b: unknown): Block | undefined {
  if (!thing(b) || !TYPES.includes(b.type as string) || typeof b.text !== 'string') return;
  const lines = linesOf(b.lines);
  const size = b.text.length;
  const foot = some(b.foot, (f): Foot | false => {
    if (!thing(f) || !nth(f.at) || f.at > size || !text(f.text, 100000) || !f.text) return false;
    const where = linesOf(f.lines);
    return { at: f.at, text: f.text, ...(nth(f.mark) && f.mark <= f.at && { mark: f.mark }), ...(where.length && { lines: where }) };
  });
  return { type: b.type as Block['type'], text: b.text, ...(lines.length && { lines }), ...(foot.length && { foot }), ...(b.apart === true && { apart: true }) };
}
const linesOf = (l: unknown) => some(l, (x) => thing(x) && LINE.every((k) => typeof x[k] === 'number' && Number.isFinite(x[k])) && (Object.fromEntries(LINE.map((k) => [k, x[k]])) as unknown as PdfLine));
const LINE = ['page', 'x', 'y', 'w', 'h', 'from', 'to'] as const;
/** Undefined if anything in it is not understood: a book with holes is not the same book. */
function chaptersOf(c: unknown): Chapter[] | undefined {
  if (!Array.isArray(c) || !c.length) return;
  const out = some(c, (x) => thing(x) && typeof x.title === 'string' && Array.isArray(x.blocks) && { title: x.title, blocks: some(x.blocks, block) });
  return out.length === c.length && out.every((x, i) => x.blocks.length === (c[i] as Chapter).blocks.length) && out.some((x) => x.blocks.length) ? out : undefined;
}
/** Its places, as long as they are in that text. */
function inside(d: DocMeta, chapters: Chapter[]): DocMeta {
  const is = (p?: Place) => !!p && p.block < (chapters[p.chapter]?.blocks.length ?? 0) && (!!p.lang || p.from <= end(chapters[p.chapter].blocks[p.block]));
  const end = (b: Block) => (b.foot ? footStart(b, b.foot.length) : b.text.length);
  let n = 0;
  const offsets = chapters.map((c) => { const at = n; for (const b of c.blocks) n += b.text.length; return at; });
  return {
    ...d, chars: d.chars || n, chapterOffsets: d.chapterOffsets.length === chapters.length ? d.chapterOffsets : offsets,
    position: d.position.chapter < chapters.length ? d.position : { chapter: 0, segment: 0 },
    marks: d.marks?.filter(is), last: is(d.last) ? d.last : undefined, spot: is(d.spot) ? d.spot : undefined, stop: is(d.stop) ? d.stop : undefined,
  };
}
/** Whether there is such a stretch in a text with these chapters. */
const fits = (p: Stretch, parts: number[]) => p.last < (parts[p.chapter] ?? 0);
function note(n: unknown): Note | undefined {
  if (!thing(n) || !text(n.id, 80) || !text(n.doc, 80) || !text(n.text, 100000) || !n.text || !when(n.at)) return;
  const p = place(n.place);
  const at = n.place as Raw;
  const stretch = p && nth(at.last) && nth(at.to) && at.last >= p.block ? { ...p, last: at.last, to: at.to, ...(share(at.partTo) && { partTo: at.partTo }) } : undefined;
  // One that was on some words is not about the whole book.
  if (n.place !== undefined && !stretch) return;
  return {
    id: n.id, doc: n.doc, text: n.text, at: n.at, ...(stretch && { place: stretch }), ...(text(n.quote, 100000) && { quote: n.quote }), ...(n.open === true && { open: true }),
    ...Object.fromEntries((['edited', 'shown'] as const).filter((k) => when(n[k])).map((k) => [k, n[k]])),
  };
}

const ONE_OF: { [K in keyof Settings]?: readonly Settings[K][] } = {
  uiLang: ['en', 'es'], theme: ['system', 'light', 'papyrus', 'dark', 'night'], font: ['serif', 'sans', 'system'], width: ['narrow', 'normal', 'wide'], onResume: ['exact', 'back', 'sentence', 'block'],
  footBooks: ['off', 'other', 'same'], footPapers: ['off', 'other', 'same'], footWhen: ['block', 'sentence'],
};
const BETWEEN: { [K in keyof Settings]?: [number, number] } = { fontSize: [14, 34], lineHeight: [1.3, 2.2], rate: [0.5, 3], backSeconds: [1, 60], audioLimitMb: [100, 5000], volume: [0, 1] };
const SHELVES = { group: ['none', 'author', 'genre', 'form', 'decade', 'status', 'tag', 'lang'], sort: ['recent', 'title', 'author', 'year'], layout: ['covers', 'small', 'list'] } as const;

/** Settings that are what they should be, inside and out: the app reads them before anything else. The rest stay as they are. */
export function known(s: unknown): Partial<Settings> {
  return pairs(s, (v, key) => {
    const k = key as keyof Settings;
    if (!Object.hasOwn(DEFAULTS, k) || (KEPT_HERE as readonly string[]).includes(k)) return;
    if (ONE_OF[k]) return (ONE_OF[k] as unknown[]).includes(v) ? v : undefined;
    if (BETWEEN[k]) return count(v) ? Math.min(BETWEEN[k][1], Math.max(BETWEEN[k][0], v)) : undefined;
    if (k === 'voices' || k === 'standInVoices') return pairs(v, voice);
    if (k === 'footVoices') return pairs(v, (x) => (text(x, 300) ? x : undefined));
    if (k === 'library') return pairs(v, (x, f) => (f in SHELVES ? (SHELVES[f as keyof typeof SHELVES] as readonly unknown[]).includes(x) ? x : undefined : typeof DEFAULTS.library[f as 'tips'] === 'boolean' && typeof x === 'boolean' ? x : undefined));
    if (k === 'looks')
      return some(v, (l) => {
        try {
          return thing(l) && text(l.id, 80) && !!l.id && { ...readTheme(JSON.stringify(l)), id: l.id };
        } catch {
          return;
        }
      });
    return typeof v === typeof DEFAULTS[k] && (typeof v === 'boolean' || text(v, 200)) ? v : undefined;
  }) as Partial<Settings>;
}
/** They take the place of the ones here, except the themes that the person has made or brought, which are added. */
function useSettings(s: Partial<Settings>) {
  settings.set((now) => {
    const all = clean({ ...now, ...s, library: { ...now.library, ...s.library }, voices: { ...now.voices, ...s.voices }, footVoices: { ...now.footVoices, ...s.footVoices }, standInVoices: { ...now.standInVoices, ...s.standInVoices } });
    return { ...all, looks: [...now.looks, ...all.looks.filter((l) => !now.looks.some((x) => x.id === l.id))] };
  });
}

export async function open(file: Blob): Promise<Opened> {
  let index: Index | undefined;
  let zip: ZipReader;
  try {
    zip = await ZipReader.open(file);
    index = parse<Index>(await zip.read('aedo.json', CARDS));
  } catch {
    throw new BackupError('bad');
  }
  if (!thing(index) || index.app !== APP || !Array.isArray(index.docs)) throw new BackupError('bad');
  if (index.format > FORMAT) throw new BackupError('new');
  return { at: when(index.at) ? index.at : 0, docs: some(index.docs, (d) => thing(d) && card(d as unknown as Kept)), notes: some(index.notes, note), settings: known(index.settings), zip };
}

export interface Brought {
  added: number;
  joined: number;
  notes: number;
  /** Books that were damaged in the file. */
  lost: number;
  /** Those that came back without something that was damaged. */
  part: number;
}

/** Nobody has written so much in a book, in bytes, nor has so many of them. Once read it takes many times more of the memory. */
const MUCH = 1e8;
const CARDS = 5e7;
const IMAGES = ['jpeg', 'jpg', 'png', 'webp', 'gif', 'avif'];

/** Nothing of what is here is deleted or repeated: a book that is already here only gets what it lacks. */
export async function restore(b: Opened, withSettings: boolean, signal: AbortSignal, step: Step): Promise<Brought> {
  await prepare(signal);
  stopped(signal);
  const out: Brought = { added: 0, joined: 0, notes: 0, lost: 0, part: 0 };
  const names = new Map(b.zip.names().map((n) => [n.replace(/\.\w+$/, ''), n]));
  /** The book of this turn lacks something that was in the file. */
  let hurt = false;
  const bad = () => void (hurt = true);
  const part = async (kind: string, id: string) => b.zip.read(names.get(`${kind}/${id}`) ?? '', kind === 'originals' ? undefined : MUCH).catch(bad);
  const more = async <T,>(kind: string, id: string) => {
    try {
      return parse<T>((await part(kind, id)) ?? undefined);
    } catch {
      bad();
    }
  };
  try {
    if (withSettings) useSettings(b.settings);
    for (const [i, raw] of b.docs.entries()) {
      stopped(signal);
      step(i, b.docs.length);
      hurt = false;
      try {
        const chapters = raw.waiting ? undefined : chaptersOf(await more('books', raw.id));
        // Of one that is still to be read, nobody knows yet what there is in it.
        const d = chapters ? inside(raw, chapters) : { ...raw, position: { chapter: 0, segment: 0 }, progress: 0, marks: undefined, last: undefined, spot: undefined, stop: undefined };
        const original = await part('originals', d.id);
        stopped(signal);
        if (d.waiting ? !original : !chapters) {
          out.lost++;
          continue;
        }
        const print = chapters && printOf({ id: d.id, chapters });
        const { docs } = library.get();
        // The same one, the same text, or the same file, when one of the two has not been read yet.
        const old = docs.find((x) => x.id === d.id) ?? docs.find((x) => !!print && x.print === print) ?? docs.find((x) => !!d.file && x.file === d.file && !(x.print && print));
        const id = old?.id ?? d.id;
        const same = !!print && print === old?.print;
        // The same text may be divided into other chapters here.
        const parts = (chapters ?? []).map((x) => x.blocks.length);
        const move = <P extends Place>(p: P) => (same && old?.parts ? placeIn(flat(p, parts), old.parts) : undefined);
        const cover = await part('covers', d.id);
        const ext = names.get(`covers/${d.id}`)?.split('.').pop() ?? '';
        const picture = cover && IMAGES.includes(ext) ? new Blob([cover], { type: `image/${ext}` }) : undefined;
        const file = original && new Blob([original], { type: d.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' });
        const meta: DocMeta = { ...d, id, print, parts: chapters && parts, hasOriginal: d.hasOriginal && (!!file || !!d.shared), ...(old?.waiting && !d.waiting && mine(old, d)) };
        if (!old || (old.waiting && !d.waiting)) {
          if (d.waiting) await addWaiting([{ meta, file, cover: picture }]);
          else await addDoc(meta, { id, chapters: chapters! }, d.hasOriginal ? file : undefined, picture);
          // One that was still to be read no longer needs to be.
          library.set((l) => ({ docs: [...l.docs.filter((x) => x.id !== id), meta] }));
          if (old) out.joined++;
          else out.added++;
        } else if (d.waiting && old.waiting?.why === 'gone') {
          // Its file was no longer on this device.
          await putFile(id, file!);
          await join(id, d);
          await update(id, () => ({ waiting: {} }));
          out.joined++;
        } else {
          // What can no longer be read here is in the copy.
          if (same && String(parts) === String(old.parts) && !(await getContent(id).catch(() => undefined))) await addDoc(library.get().docs.find((x) => x.id === id) ?? old, { id, chapters: chapters! });
          if (same && d.noted && !old.noted) await complete(id, chapters!);
          await join(id, d, same ? move : undefined);
          stopped(signal);
          if (picture && !(await getCover(id))) await putCover(id, picture);
          // Its pages are also missing when there was no room for them the first time.
          if (file && d.hasOriginal && d.kind === old.kind && !(await getFile(id))) {
            await putFile(id, file);
            await update(id, () => ({ hasOriginal: true }));
          }
          out.joined++;
        }
        // What was said of another version of the text has no place in this one.
        if (!old || old.waiting || (same && String(parts) === String(old.parts))) await extras(id, await more<Translated[]>('translations', d.id), await more<Cast[]>('characters', d.id));
        const c = old && !same ? await getContent(id) : undefined;
        const put = (x: Note) => {
          const n = x.place && !fits(x.place, parts) ? { ...x, place: undefined } : x;
          if (same) return { ...n, place: n.place && move(n.place) };
          const there = c ? settle(n, c) : n;
          return c && there.place && !fits(there.place, c.chapters.map((y) => y.blocks.length)) ? { ...there, place: undefined } : there;
        };
        out.notes += await jot(id, b.notes.filter((n) => n.doc === d.id).map(put));
        if (hurt) out.part++;
      } catch (e) {
        if (['QuotaExceededError', 'AbortError'].includes((e as Error).name)) throw e;
        console.error(e);
        out.lost++;
      }
    }
    step(b.docs.length, b.docs.length);
  } finally {
    // What came before it was stopped stays.
    if (out.added || out.joined) {
      keepSafe();
      void enrich();
      void import('./waiting').then((m) => m.read());
    }
  }
  return out;
}

/** Nobody else had to know that the person has it. */
const secret = (d: DocMeta) => !!d.hidden || !!d.shared?.private;

/** A book that was still to be read here takes its text from the copy, and not what the person had already said of it. */
function mine(old: DocMeta, d: DocMeta): Partial<DocMeta> {
  const own = [...new Set([...(d.own ?? []), ...(old.own ?? [])])];
  return {
    ...Object.fromEntries((old.own ?? []).filter((k) => ['title', 'author', 'year', 'publisher', 'genres', 'form'].includes(k)).map((k) => [k, old[k as 'title']])),
    ...(own.length && { own }), ...(old.tags && { tags: [...new Set([...old.tags, ...(d.tags ?? [])])] }), addedAt: old.addedAt, favorite: old.favorite || d.favorite, hidden: old.hidden || (old.shared ? secret(d) : d.hidden) || undefined,
    share: old.share, shareMine: old.shareMine, shared: old.shared ?? d.shared,
  };
}

/** What a book of mine lacks: bookmarks, labels, and the place where it was if it is a later one. `move`: where its places are here, if the text is the same. */
async function join(id: string, d: DocMeta, move?: <P extends Place>(p: P) => P | undefined) {
  const here = library.get().docs.find((x) => x.id === id);
  // Its sentences may be others here, with the voices of its characters or in another language.
  const stop = d.stop && move?.(d.stop);
  const read = here && stop ? await contentOf(here) : undefined;
  const key = (m: Mark) => `${m.chapter}:${m.block}:${m.from}:${m.lang ?? ''}`;
  if (player.get().doc?.id === id) flush();
  let go: (() => void) | undefined;
  const gone = goneHere(id);
  await update(id, (x) => {
    const has = new Set(x.marks?.map(key));
    const ids = new Set(x.marks?.map((m) => m.id));
    const more = move ? (d.marks ?? []).flatMap((m) => move(m) ?? []).filter((m) => !has.has(key(m))).map((m) => (gone[m.id] || ids.has(m.id) ? { ...m, id: newId() } : m)) : [];
    const now = player.get();
    const open = now.doc?.id === id;
    const c = (open ? now.content : null) ?? read;
    const ahead = !!stop && (!x.stop || later({ ...stop, progress: d.progress }, { ...x.stop, progress: x.progress }));
    const seat = ahead && c ? seatAt(x, c, stop!) : undefined;
    // With the book open it goes there, and whoever is listening to it only hears about it.
    if (seat && open) go = () => arrive(id, stop!, t('backup'));
    return {
      ...(more.length && { marks: [...(x.marks ?? []), ...more] }),
      ...(d.tags?.length && { tags: [...new Set([...(x.tags ?? []), ...d.tags])] }),
      ...(d.favorite && { favorite: true }),
      // What is private in one of the two places is private.
      ...(secret(d) && !x.shared?.private && { hidden: true }),
      ...(seat && !(open && now.playing) && { ...seat, stop, within: undefined, last: d.last && move?.(d.last), progress: d.progress, finishedAt: d.finishedAt, openedAt: Math.max(x.openedAt ?? 0, d.openedAt ?? 0) || undefined }),
    };
  });
  go?.();
}

async function extras(id: string, texts: Translated[] | undefined, casts: Cast[] | undefined) {
  if (Array.isArray(texts)) {
    const here = new Map((await allTexts(id)).map((x) => [`${x.to}:${x.chapter}`, x]));
    const good = texts.filter((x) => text(x?.to, 20) && thing(x) && nth(x.chapter) && x.blocks && typeof x.blocks === 'object' && Object.values(x.blocks).every((v) => typeof v === 'string'));
    await restoreTexts(good.map((x) => ({ key: `${id}:${x.to}:${x.chapter}`, doc: id, to: x.to, chapter: x.chapter, blocks: { ...x.blocks, ...here.get(`${x.to}:${x.chapter}`)?.blocks } })));
  }
  if (Array.isArray(casts)) {
    const here = new Set((await allCasts(id)).map((c) => c.key));
    const good = some(casts, (c) => castOf(c, id));
    await restoreCasts(good.filter((c) => !here.has(c.key)));
  }
}

function castOf(c: unknown, doc: string): Cast | undefined {
  if (!thing(c) || !text(c.key, 200) || !text(c.doc, 80) || !c.key.startsWith(c.doc) || !when(c.at)) return;
  const people = some(c.people, (p) => thing(p) && nth(p.id) && text(p.name, 200) && { id: p.id, name: p.name, others: some(p.others, (o) => text(o, 200) && o), gender: p.gender === 'f' ? ('f' as const) : ('m' as const), age: count(p.age) ? Math.min(3, Math.floor(p.age)) : 2, about: text(p.about) ? p.about : '' });
  const speech = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && Number.isFinite(n));
  return {
    key: castKey(doc, c.key.slice(c.doc.length + 1)), doc, at: c.at, people, narrator: nth(c.narrator) ? c.narrator : null,
    who: pairs(c.who, (b) => pairs(b, (l) => some(l, (x) => speech(x) && x))), fixed: pairs(c.fixed, (n) => (typeof n === 'number' && Number.isFinite(n) ? n : undefined)),
    voices: pairs(c.voices, (e) => pairs(e, (v) => (thing(v) && text(v.id, 300) ? { id: v.id, ...(v.own === true && { own: true }) } : undefined))),
    on: c.on === true, ...Object.fromEntries((['later', 'done', 'paused', 'renew'] as const).filter((k) => c[k] === true).map((k) => [k, true])), ...(text(c.how, 20) && { how: c.how as Cast['how'] }),
  };
}

/** The notes that are not here, or are here as they were before. */
async function jot(id: string, list: Note[]): Promise<number> {
  if (!list.length) return 0;
  const gone = goneHere(id);
  const asked = new Set(list.map((n) => n.id));
  const here = new Map(notes.get().list.filter((n) => asked.has(n.id)).map((n) => [n.id, n]));
  const back = list.filter((n) => (here.get(n.id)?.doc ?? id) === id).map((n) => {
    const old = here.get(n.id);
    // A copy never lets the others read anything: whoever wants them to, chooses it again.
    if (old) return n.open && !old.open ? { ...n, open: undefined, shown: old.shown } : n;
    // Deleted here after the copy was made: whoever brings it back wants it, also on their other devices.
    return gone[n.id] ? { ...n, edited: after(gone[n.id]), open: undefined, shown: after(gone[n.id]) } : n.open ? { ...n, open: undefined, shown: 0 } : n;
  });
  const { put } = blend(id, [...here.values()].filter((n) => n.doc === id), { notes: back }, {}, false);
  if (!put.length) return 0;
  await putNotes(put);
  const ids = new Set(put.map((n) => n.id));
  notes.set((s) => ({ list: [...s.list.filter((n) => !ids.has(n.id)), ...put] }));
  if (put.some((n) => gone[n.id])) await update(id, (d) => ({ gone: Object.fromEntries(Object.entries(d.gone ?? {}).filter(([k]) => !ids.has(k))) }));
  return put.length;
}

// From Settings. It goes on even if the person leaves that screen.

export const copying = new Store<{ job: 'save' | 'restore' | null; share: number }>({ job: null, share: 0 });
let control = new AbortController();
export const cancelCopy = () => control.abort();

/** False when it was stopped. */
export async function copy<T>(job: 'save' | 'restore', f: (signal: AbortSignal, step: (share: number) => void) => Promise<T>): Promise<T | false> {
  if (copying.get().job) return false;
  control = new AbortController();
  const { signal } = control;
  copying.set({ job, share: 0 });
  try {
    return await f(signal, (share) => copying.set({ share }));
  } catch (e) {
    if ((e as Error).name === 'AbortError') return false;
    throw e;
  } finally {
    copying.set({ job: null });
  }
}
