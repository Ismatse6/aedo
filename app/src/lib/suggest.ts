import type { Genre } from './books';
import { browse, mayAsk, sameTitle, words, type Found, type Wish } from './catalog';
import type { DocMeta } from './types';

export interface Suggestion extends Found {
  /** Why it is here: another by its author, or one of the same kind. */
  why: { author?: string; genre?: string };
}

const KEY = 'aedo.suggest';
const DAYS = 14 * 864e5;
type Saved = Record<string, { at: number; list: Found[] }>;

const saved = (): Saved => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
};

/** Answers are kept for two weeks: the catalogue hardly changes, and this way they also show offline. */
async function ask(w: Wish, signal?: AbortSignal): Promise<Found[]> {
  const key = JSON.stringify([w.author, w.genre, w.years, w.lang, 3]);
  const all = saved();
  if (all[key] && Date.now() - all[key].at < DAYS) return all[key].list;
  if (!mayAsk()) return all[key]?.list ?? [];
  const list = await browse(w, signal);
  const fresh = Object.entries({ ...saved(), [key]: { at: Date.now(), list } }).sort((a, b) => b[1].at - a[1].at).slice(0, 40);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(fresh)));
  } catch {
    /* no room: they are asked for again next time */
  }
  return list;
}

/** Leaves out what the person already has, and repeated works. */
export function unread(list: Found[], docs: DocMeta[]): Found[] {
  const out: Found[] = [];
  for (const f of list) {
    if (docs.some((d) => d.work === f.work || sameTitle(d.title, f.title) || (f.original && sameTitle(d.title, f.original)))) continue;
    const twin = out.find((o) => sameTitle(o.title, f.title));
    // Of two cards for one work, the older date is when it came out; the other is a reprint.
    if (!twin) out.push({ ...f });
    else if (f.year && f.year < (twin.year ?? Infinity) && twin.author === f.author) twin.year = f.year;
  }
  return out;
}

const sameAuthor = (a?: string, b?: string) => {
  const x = new Set(words(a ?? ''));
  return words(b ?? '').filter((w) => w.length > 2 && x.has(w)).length > 0;
};

/** Nobody publishes over more than sixty years: such a date is that of a reprint (Bartleby, 1966). */
const believable = (year?: number, other?: number) => (year && other && Math.abs(year - other) > 60 ? undefined : year);

/** A few books, in the language asked for, for whoever is enjoying this one: from its author, and of its kind and time. */
export async function similar(d: DocMeta, docs: DocMeta[], lang: string, signal?: AbortSignal): Promise<Suggestion[]> {
  const genre = d.genres?.find((g) => g !== 'novel') ?? d.genres?.[0];
  const years: [number, number] | undefined = d.year ? [d.year - 20, d.year + 20] : undefined;
  const none: Found[] = [];
  const [his, like] = await Promise.all([
    d.author ? ask({ author: d.author, lang }, signal) : none,
    // One of the two is enough to have something to show.
    genre ? ask({ genre, years, lang }, signal).catch(() => none) : none,
  ]);
  const out: Suggestion[] = unread(his, docs).filter((f) => sameAuthor(f.author, d.author)).slice(0, 2).map((f) => ({ ...f, year: believable(f.year, d.year), why: { author: f.author } }));
  const near = unread(like, docs).filter((f) => f.genres.includes(genre as Genre) && !sameAuthor(f.author, d.author) && !out.some((o) => o.work === f.work));
  // One per author, or a single saga would fill it all.
  out.push(...near.filter((f, i) => near.findIndex((g) => g.author === f.author) === i).slice(0, 6 - out.length).map((f) => ({ ...f, why: { genre } })));
  return out;
}

/** Up to three books that meet a filter and are not in the library. */
export async function fitting(w: Wish, docs: DocMeta[], signal?: AbortSignal): Promise<Suggestion[]> {
  // The catalogue also files essays about a genre under it.
  const list = unread(await ask(w, signal), docs).filter((f) => !w.genre || f.genres.includes(w.genre as Genre));
  const mixed = w.author ? list : list.filter((f, i) => list.findIndex((g) => g.author === f.author) === i);
  return mixed.slice(0, 3).map((f) => ({ ...f, why: {} }));
}
