import { addDoc, addWaiting, allCasts, allDocs, allNotes, allTexts, getContent, getCover, getFile, putCover, putFile, putNotes, restoreCasts, restoreTexts, type Translated } from './db';
import { castKey } from './cast';
import { enrich, update } from './enrich';
import { keepSafe, library, newId } from './library';
import { fileUrl } from './native';
import { notes, settle } from './notes';
import { player, seatAt } from './player';
import { deliver } from './save';
import { clean, DEFAULTS, settings, type Settings } from './settings';
import { Store } from './store';
import { blend, flat, later, placeIn, prepare, printOf } from './sync';
import { contentOf } from './tongue';
import type { Cast, DocContent, DocMeta, Mark, Note, Place } from './types';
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
  docs: DocMeta[];
  notes: Note[];
  settings: Partial<Settings>;
}

/** What only makes sense on the device where it was, or with its keys. */
const KEPT_HERE = ['servers', 'activeServer', 'onboarded', 'lastVoices', 'autoShare', 'shareMine'] as const satisfies (keyof Settings)[];

const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const parse = <T>(b: Uint8Array | undefined) => b && (JSON.parse(new TextDecoder().decode(b)) as T);

type Step = (done: number, of: number) => void;
const stopped = (signal: AbortSignal) => {
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
};

export async function pack(signal: AbortSignal, step: Step): Promise<Blob> {
  await prepare();
  const zip = new ZipWriter();
  const docs: DocMeta[] = [];
  const all = await allDocs();
  for (const [i, d] of all.entries()) {
    stopped(signal);
    step(i, all.length);
    const [content, file, cover, texts, casts] = await Promise.all([getContent(d.id), getFile(d.id), getCover(d.id), allTexts(d.id), allCasts(d.id)]);
    let original = file && { data: new Uint8Array(file.data), mime: file.mime };
    if (d.waiting?.path) {
      // It has not been read yet, and it is only in the files of the phone.
      const b = await fetch(fileUrl(d.waiting.path)).then((r) => (r.ok ? r.blob() : undefined), () => undefined);
      if (b) original = { data: new Uint8Array(await b.arrayBuffer()), mime: d.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' };
    }
    if (!content && !(d.waiting && original)) continue;
    const { saved: _, share: _s, shareMine: _m, told: _t, came: _c, ...meta } = d;
    docs.push({ ...meta, ...(d.waiting && { waiting: {} }) });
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
  return zip.end();
}

/** The last stretch is saving it, which on a phone also takes a while. */
export async function save(signal: AbortSignal, step: (share: number) => void, done: string) {
  const blob = await pack(signal, (n, of) => step(of ? (n / of) * 0.9 : 0.9));
  const day = new Intl.DateTimeFormat('sv-SE').format(new Date());
  await deliver(blob, `Aedo ${day}`, 'zip', done, (f) => {
    stopped(signal);
    step(0.9 + f * 0.1);
  });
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
const KINDS = ['pdf', 'epub', 'docx', 'odt', 'pptx', 'rtf', 'markdown', 'text', 'web', 'html', 'photo'];
const TYPES = ['h1', 'h2', 'h3', 'p', 'quote', 'li', 'code'];
const isPlace = (p: unknown): boolean => !!p && ['chapter', 'block', 'from'].every((k) => count((p as Record<string, unknown>)[k]));
const isMark = (m: Mark) => isPlace(m) && text(m.id, 80) && count(m.at);

/** What else is known of a document, and of what kind it has to be. */
const MORE = {
  string: ['author', 'print', 'publisher', 'isbn', 'work', 'file'],
  number: ['openedAt', 'finishedAt', 'year', 'pages', 'looked', 'page', 'within'],
  boolean: ['hasOriginal', 'named', 'favorite', 'hidden'],
} as const satisfies Record<string, (keyof DocMeta)[]>;
const isVoice = (v: unknown) => !!v && ['source', 'engine', 'id', 'name', 'lang'].every((k) => text((v as Record<string, unknown>)[k], 300));

/** A file may come from anywhere: only what the app knows is taken, and only if it is what it should be. */
function card(d: DocMeta): DocMeta | null {
  if (!d || !text(d.id, 80) || !text(d.title) || !KINDS.includes(d.kind) || !text(d.lang, 20) || !count(d.addedAt) || !count(d.chars) || !count(d.progress)) return null;
  if (!Array.isArray(d.chapterOffsets) || !d.chapterOffsets.every(count) || !count(d.position?.chapter) || !count(d.position?.segment)) return null;
  const simple = Object.entries(MORE).flatMap(([type, keys]) => keys.filter((k) => typeof d[k] === type && (type !== 'number' || count(d[k])) && (type !== 'string' || text(d[k]))).map((k) => [k, d[k]] as const));
  const lists = (['genres', 'tags', 'own'] as const).flatMap((k) => (Array.isArray(d[k]) ? [[k, d[k].filter((x) => text(x, 200))] as const] : []));
  const { tongue, shared } = d;
  return {
    ...Object.fromEntries([...simple, ...lists]),
    id: d.id, title: d.title, kind: d.kind, lang: d.lang, addedAt: d.addedAt, chars: d.chars, progress: Math.min(1, d.progress), hasOriginal: d.hasOriginal === true,
    chapterOffsets: d.chapterOffsets, position: { chapter: d.position.chapter, segment: d.position.segment },
    ...(['book', 'paper', 'article', 'document'].includes(d.form!) && { form: d.form }),
    ...(text(d.source) && /^https?:\/\//i.test(d.source) && { source: d.source }),
    ...(Array.isArray(d.marks) && { marks: d.marks.filter(isMark) }),
    ...(isPlace(d.last) && count(d.last!.at) && { last: d.last }),
    ...(isPlace(d.spot) && { spot: d.spot }),
    ...(isPlace(d.stop) && count(d.stop!.at) && { stop: d.stop }),
    ...(isVoice(d.voice) && { voice: d.voice }),
    ...(tongue && text(tongue.to, 20) && { tongue: { to: tongue.to, on: tongue.on === true, ...(isVoice(tongue.voice) && { voice: tongue.voice }) } }),
    // Only if this device uses that server too.
    ...(shared && settings.get().servers.some((s) => s.id === shared.server) && text(shared.id, 80) && { shared }),
    ...(d.waiting && { waiting: {} }),
  };
}
const isText = (c: unknown): c is DocContent['chapters'] =>
  Array.isArray(c) && c.length > 0 && c.every((x) => typeof x?.title === 'string' && Array.isArray(x.blocks) && x.blocks.every((b: { type: string; text: unknown }) => TYPES.includes(b?.type) && typeof b.text === 'string'));
const isNote = (n: Note) => !!n && text(n.id, 80) && text(n.doc, 80) && text(n.text, 100000) && count(n.at) && [n.edited, n.shown].every((x) => x === undefined || count(x)) && (!n.place || (isPlace(n.place) && count(n.place.last) && count(n.place.to)));

/** Settings that are of the same kind as the ones here. The rest stay as they are. */
export function known(s: Partial<Settings> | undefined): Partial<Settings> {
  const same = (a: unknown, b: unknown) => typeof a === typeof b && Array.isArray(a) === Array.isArray(b) && a !== null;
  return Object.fromEntries(Object.entries(s ?? {}).filter(([k, v]) => k in DEFAULTS && !(KEPT_HERE as readonly string[]).includes(k) && same(v, DEFAULTS[k as keyof Settings])));
}
/** They take the place of the ones here, except the themes that the person has made or brought, which are added. */
function useSettings(s: Partial<Settings>) {
  settings.set((now) => {
    const all = clean({ ...now, ...s, library: { ...now.library, ...s.library }, voices: { ...now.voices, ...s.voices }, standInVoices: { ...now.standInVoices, ...s.standInVoices } });
    return { ...all, looks: [...now.looks, ...all.looks.filter((l) => !now.looks.some((x) => x.id === l.id))] };
  });
}

export async function open(file: Blob): Promise<Opened> {
  let index: Index | undefined;
  let zip: ZipReader;
  try {
    zip = await ZipReader.open(file);
    index = parse<Index>(await zip.read('aedo.json'));
  } catch {
    throw new BackupError('bad');
  }
  if (index?.app !== APP || !Array.isArray(index.docs)) throw new BackupError('bad');
  if (index.format > FORMAT) throw new BackupError('new');
  return { at: index.at, docs: index.docs.flatMap((d) => card(d) ?? []), notes: (index.notes ?? []).filter(isNote), settings: known(index.settings), zip };
}

export interface Brought {
  added: number;
  joined: number;
  notes: number;
  /** Books that were damaged in the file. */
  lost: number;
}

const IMAGES = ['jpeg', 'jpg', 'png', 'webp', 'gif', 'avif'];

/** Nothing of what is here is deleted or repeated: a book that is already here only gets what it lacks. */
export async function restore(b: Opened, withSettings: boolean, signal: AbortSignal, step: Step): Promise<Brought> {
  await prepare();
  const out: Brought = { added: 0, joined: 0, notes: 0, lost: 0 };
  const names = new Map(b.zip.names().map((n) => [n.replace(/\.\w+$/, ''), n]));
  const part = async (kind: string, id: string) => b.zip.read(names.get(`${kind}/${id}`) ?? '').catch(() => undefined);
  if (withSettings) useSettings(b.settings);
  try {
    for (const [i, d] of b.docs.entries()) {
      stopped(signal);
      step(i, b.docs.length);
      try {
        const chapters = d.waiting ? undefined : parse<unknown>(await part('books', d.id));
        const original = await part('originals', d.id);
        if (d.waiting ? !original : !isText(chapters)) {
          out.lost++;
          continue;
        }
        const print = d.waiting ? undefined : printOf({ id: d.id, chapters: chapters as DocContent['chapters'] });
        const { docs } = library.get();
        // The same one, the same text, or the same file, when one of the two has not been read yet.
        const old = docs.find((x) => x.id === d.id) ?? docs.find((x) => !!print && x.print === print) ?? docs.find((x) => !!d.file && x.file === d.file && !(x.print && print));
        const id = old?.id ?? d.id;
        const same = !!print && print === old?.print;
        // The same text may be divided into other chapters here.
        const parts = ((chapters ?? []) as DocContent['chapters']).map((x) => x.blocks.length);
        const move = <P extends Place>(p: P) => (same && old?.parts ? placeIn(flat(p, parts), old.parts) : undefined);
        const cover = await part('covers', d.id);
        const ext = names.get(`covers/${d.id}`)?.split('.').pop() ?? '';
        const picture = cover && IMAGES.includes(ext) ? new Blob([cover], { type: `image/${ext}` }) : undefined;
        const file = original && new Blob([original], { type: d.kind === 'pdf' ? 'application/pdf' : 'application/epub+zip' });
        const meta: DocMeta = { ...d, id, print, hasOriginal: d.hasOriginal && (!!file || !!d.shared) };
        if (!old || (old.waiting && !d.waiting)) {
          if (d.waiting) await addWaiting([{ meta, file, cover: picture }]);
          else await addDoc(meta, { id, chapters: chapters as DocContent['chapters'] }, d.hasOriginal ? file : undefined, picture);
          // One that was still to be read no longer needs to be.
          library.set((l) => ({ docs: [...l.docs.filter((x) => x.id !== id), meta] }));
          if (old) out.joined++;
          else out.added++;
        } else {
          await join(id, d, same ? move : undefined);
          if (picture && !(await getCover(id))) await putCover(id, picture);
          if (file && old.hasOriginal && !(await getFile(id))) await putFile(id, file);
          out.joined++;
        }
        // What was said of another version of the text has no place in this one.
        if (!old || old.waiting || (same && String(parts) === String(old.parts))) await extras(id, parse<Translated[]>(await part('translations', d.id)), parse<Cast[]>(await part('characters', d.id)));
        const c = old && !same ? await getContent(id) : undefined;
        const put = (n: Note) => (same ? { ...n, place: n.place && move(n.place) } : c ? settle(n, c) : n);
        out.notes += await jot(id, b.notes.filter((n) => n.doc === d.id).map(put));
      } catch (e) {
        if (['QuotaExceededError', 'AbortError'].includes((e as Error).name)) throw e;
        console.error(e);
        out.lost++;
      }
    }
    step(b.docs.length, b.docs.length);
  } finally {
    // What came before it was stopped stays.
    if (out.added) {
      keepSafe();
      void enrich();
      void import('./waiting').then((m) => m.read());
    }
  }
  return out;
}

/** What a book of mine lacks: bookmarks, labels, and the place where it was if it is a later one. `move`: where its places are here, if the text is the same. */
async function join(id: string, d: DocMeta, move?: <P extends Place>(p: P) => P | undefined) {
  const here = library.get().docs.find((x) => x.id === id);
  // Its sentences may be others here, with the voices of its characters or in another language.
  const stop = d.stop && move?.(d.stop);
  const c = here && stop ? await contentOf(here) : undefined;
  const key = (m: Mark) => `${m.chapter}:${m.block}:${m.from}:${m.lang ?? ''}`;
  await update(id, (x) => {
    const has = new Set(x.marks?.map(key));
    const ids = new Set(x.marks?.map((m) => m.id));
    const more = move ? (d.marks ?? []).flatMap((m) => move(m) ?? []).filter((m) => !has.has(key(m))).map((m) => (x.gone?.[m.id] || ids.has(m.id) ? { ...m, id: newId() } : m)) : [];
    const ahead = !!stop && (!x.stop || later({ ...stop, progress: d.progress }, { ...x.stop, progress: x.progress })) && player.get().doc?.id !== id;
    const seat = ahead && c ? seatAt(x, c, stop!) : undefined;
    return {
      ...(more.length && { marks: [...(x.marks ?? []), ...more] }),
      ...(d.tags?.length && { tags: [...new Set([...(x.tags ?? []), ...d.tags])] }),
      ...(d.favorite && { favorite: true }),
      ...(seat && { ...seat, stop, within: undefined, last: d.last && move?.(d.last), progress: d.progress, finishedAt: d.finishedAt, openedAt: Math.max(x.openedAt ?? 0, d.openedAt ?? 0) || undefined }),
    };
  });
}

async function extras(id: string, texts: Translated[] | undefined, casts: Cast[] | undefined) {
  if (Array.isArray(texts)) {
    const here = new Map((await allTexts(id)).map((x) => [`${x.to}:${x.chapter}`, x]));
    const good = texts.filter((x) => text(x?.to, 20) && count(x.chapter) && x.blocks && typeof x.blocks === 'object' && Object.values(x.blocks).every((v) => typeof v === 'string'));
    await restoreTexts(good.map((x) => ({ key: `${id}:${x.to}:${x.chapter}`, doc: id, to: x.to, chapter: x.chapter, blocks: { ...x.blocks, ...here.get(`${x.to}:${x.chapter}`)?.blocks } })));
  }
  if (Array.isArray(casts)) {
    const here = new Set((await allCasts(id)).map((c) => c.key));
    const thing = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    const good = casts
      .filter((c) => text(c?.key, 200) && text(c.doc, 80) && Array.isArray(c.people) && c.people.every(thing) && (c.narrator === null || count(c.narrator)) && thing(c.who) && thing(c.fixed) && thing(c.voices))
      .map((c) => ({ ...c, key: castKey(id, c.key.slice(c.doc.length + 1)), doc: id }));
    await restoreCasts(good.filter((c) => !here.has(c.key)));
  }
}

/** The notes that are not here, or are here as they were before. */
async function jot(id: string, list: Note[]): Promise<number> {
  const all = await allNotes();
  const gone = library.get().docs.find((d) => d.id === id)?.gone;
  const elsewhere = new Set(all.filter((n) => n.doc !== id).map((n) => n.id));
  // Deleted here after the copy was made: whoever brings it back wants it, also on their other devices.
  const back = list.filter((n) => !elsewhere.has(n.id)).map((n) => (gone?.[n.id] ? { ...n, edited: Date.now() } : n));
  const { put } = blend(id, all.filter((n) => n.doc === id), { notes: back }, {}, Infinity);
  if (!put.length) return 0;
  await putNotes(put);
  const ids = new Set(put.map((n) => n.id));
  notes.set((s) => ({ list: [...s.list.filter((n) => !ids.has(n.id)), ...put] }));
  if (gone && put.some((n) => gone[n.id])) await update(id, (d) => ({ gone: Object.fromEntries(Object.entries(d.gone ?? {}).filter(([k]) => !ids.has(k))) }));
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
