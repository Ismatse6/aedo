import { fromFileName, genresFrom, type Genre } from './books';
import { settings } from './settings';

/**
 * Open Library, a free catalogue of books run by the Internet Archive. It only ever receives the title
 * and author of a book, or a search such as "science fiction of the sixties": never a text, and never
 * anything about documents that are not books.
 */
const SITE = 'https://openlibrary.org';

const LANG: Record<string, string> = { es: 'spa', en: 'eng', fr: 'fre', de: 'ger', it: 'ita', pt: 'por', ja: 'jpn', zh: 'chi', ru: 'rus', el: 'gre', ko: 'kor', ca: 'cat', nl: 'dut' };

interface Row {
  key: string;
  title: string;
  author_name?: string[];
  author_alternative_name?: string[];
  first_publish_year?: number;
  subject?: string[];
  cover_i?: number;
  edition_count?: number;
  editions?: { docs: { title?: string; publisher?: string[]; language?: string[]; cover_i?: number }[] };
}

const FIELDS = 'key,title,author_name,author_alternative_name,first_publish_year,subject,cover_i,edition_count,editions,editions.title,editions.publisher,editions.language,editions.cover_i';

/** The catalogue asks for calm: never more than one question per second. Its answers take a few, so up to three can be on their way. */
const GAP = import.meta.env.MODE === 'test' ? 0 : 1050;
const waiting: { go: () => void; urgent: boolean }[] = [];
let flying = 0;
let last = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function next() {
  if (timer || !waiting.length || flying >= 3) return;
  timer = setTimeout(() => {
    timer = undefined;
    // What someone is looking at goes before the cards that are filled in on their own.
    const i = Math.max(0, waiting.findIndex((w) => w.urgent));
    last = Date.now();
    flying++;
    waiting.splice(i, 1)[0].go();
    next();
  }, Math.max(0, last + GAP - Date.now()));
}

/** Those with a signal belong to something on the screen. */
async function search(params: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
  await new Promise<void>((go) => {
    waiting.push({ go, urgent: !!signal });
    next();
  });
  try {
    signal?.throwIfAborted();
    const ctl = AbortSignal.timeout(15000);
    const r = await fetch(`${SITE}/search.json?${new URLSearchParams({ fields: FIELDS, ...params })}`, { signal: signal ? AbortSignal.any([signal, ctl]) : ctl, referrerPolicy: 'no-referrer', credentials: 'omit' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return ((await r.json()) as { docs?: Row[] }).docs ?? [];
  } finally {
    flying--;
    next();
  }
}

const ARTICLES = new Set(['the', 'a', 'an', 'el', 'la', 'los', 'las', 'un', 'una', 'le', 'les', 'l', 'il', 'lo', 'der', 'die', 'das', 'o', 'os', 'as', 'de', 'of', 'del', 'y', 'and', 'et']);
export const words = (s: string) => (s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !ARTICLES.has(w));
/** Without the subtitle, the volume or the collection. */
const mainTitle = (s: string) => s.replace(/\s*[([].*$/, '').split(/\s*(?::|;| [-–—] |\. )\s*/)[0].trim() || s;
/** For recognising the same work written in two ways. */
export const sameTitle = (a: string, b: string) => {
  const [x, y] = [words(mainTitle(a)).join(' '), words(mainTitle(b)).join(' ')];
  return !!x && x === y;
};

function titlesMatch(wanted: string, found: string): boolean {
  const a = new Set(words(mainTitle(wanted)));
  const b = new Set(words(mainTitle(found)));
  if (!a.size || !b.size) return false;
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared / Math.max(a.size, b.size) >= 0.6;
}

function authorsMatch(wanted: string, found: string[] = []): boolean {
  const a = words(wanted).filter((w) => w.length > 2);
  const b = new Set(found.flatMap(words));
  return a.some((w) => b.has(w));
}

export interface Found {
  work: string;
  title: string;
  author?: string;
  year?: number;
  genres: Genre[];
  publisher?: string;
  cover?: number;
  /** Its title in the language it was written in, when it is another. */
  original?: string;
}

/** Dostoevsky is filed as Достоевский. Whoever reads him in English expects to find him as it says on the cover. */
function inLatin(row: Row): string | undefined {
  const [name] = row.author_name ?? [];
  if (!name || /\p{Script=Latin}/u.test(name)) return name;
  const other = row.author_alternative_name?.filter((a) => /^[\p{Script=Latin}\p{M}.'’ -]+$/u.test(a) && a.length < 40) ?? [];
  const short = other.filter((a) => /^\p{Lu}[\p{L}\p{M}’'-]+(?: \p{Lu}[\p{L}\p{M}’'-]+){0,2}$/u.test(a));
  // Homer has no surname; the rest are better known with it.
  return short.find((a) => a.includes(' ')) ?? short[0] ?? other[0] ?? name;
}

/** «Hijos de Dune/Children of Dune», and the like. */
const oneTitle = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').replace(/(\p{L}{3,}) ?\/ ?(?=[\p{L} ]{3}).*$/u, '$1').trim();

const readable = (row: Row): Found => {
  const edition = row.editions?.docs[0];
  return {
    work: row.key,
    title: oneTitle(edition?.title ?? row.title),
    author: inLatin(row),
    year: row.first_publish_year,
    genres: genresFrom(row.subject ?? []),
    publisher: edition?.publisher?.[0],
    cover: edition?.cover_i ?? row.cover_i,
    original: edition?.title && edition.title !== row.title ? row.title : undefined,
  };
};

/** Which of the answers is the book, if any. The most published one is that with a complete card. */
export function best(rows: Row[], title: string, author?: string): Row | undefined {
  const fit = rows.filter((r) => {
    const names = [r.title, ...(r.editions?.docs.map((e) => e.title ?? '') ?? [])];
    // Homer is filed there as Ὅμηρος: in another alphabet, being widely published has to be enough.
    const foreign = (r.edition_count ?? 0) > 50 && !/\p{Script=Latin}/u.test(r.author_name?.join('') ?? '-');
    if (author) return (authorsMatch(author, r.author_name) || foreign) && names.some((n) => titlesMatch(title, n));
    // Without an author, a common title could be any book.
    return names.some((n) => sameTitle(title, n)) && (words(title).length > 1 ? 1 : 25) <= (r.edition_count ?? 0) && !!r.author_name;
  });
  const top = fit.sort((a, b) => (b.edition_count ?? 0) - (a.edition_count ?? 0))[0];
  if (!top) return undefined;
  // The same work often has several cards, and only one of them knows when it first came out.
  const years = fit.filter((r) => r === top || (r.edition_count ?? 0) >= 5).flatMap((r) => r.first_publish_year ?? []);
  return { ...top, first_publish_year: years.length ? Math.min(...years) : undefined };
}

/** Finds a book by its ISBN or by its title and author. Null when the catalogue does not have it. */
export async function lookUp(b: { title: string; author?: string; isbn?: string; lang: string; named?: boolean }, signal?: AbortSignal): Promise<(Found & { byIsbn: boolean }) | null> {
  const lang: Record<string, string> = LANG[b.lang] ? { lang: b.lang } : {};
  if (b.isbn) {
    const row = (await search({ q: `isbn:${b.isbn}`, limit: '1' }, signal))[0];
    // A reprint nobody else has listed says little about the work: better to look for the work itself.
    if (row?.first_publish_year && row.subject?.length && (row.edition_count ?? 0) > 2) return { ...readable(row), byIsbn: true };
  }
  // The name of a file may hold the author before or after the title: the catalogue says which.
  const guesses = b.author && !b.named ? [{ title: b.title, author: b.author }] : fromFileName(b.title).map((g) => ({ ...g, author: b.author ?? g.author }));
  for (const g of guesses.slice(0, 3)) {
    const rows = await search({ q: [mainTitle(g.title), g.author].filter(Boolean).join(' ').replace(/[^\p{L}\p{N}\s]/gu, ' '), limit: '8', ...lang }, signal);
    const row = best(rows, g.title, g.author);
    if (row) return { ...readable(row), byIsbn: false };
  }
  return null;
}

export interface Wish {
  author?: string;
  genre?: string;
  years?: [number, number];
  lang?: string;
}

const SUBJECT: Partial<Record<Genre, string>> = {
  novel: 'fiction', scifi: 'science fiction', mystery: 'mystery', historical: 'historical fiction', stories: 'short stories', children: 'juvenile fiction', humour: 'humor', selfhelp: 'self-help',
  society: 'social sciences', maths: 'mathematics', computing: 'computer science', cooking: 'cooking', comics: 'graphic novels',
};

/** Well-known books that fit, the most read first. */
export async function browse(w: Wish, signal?: AbortSignal): Promise<Found[]> {
  const quote = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;
  const q = [
    w.author && `author:${quote(w.author)}`,
    w.genre && `subject:${quote(SUBJECT[w.genre as Genre] ?? w.genre)}`,
    w.years && `first_publish_year:[${w.years[0]} TO ${w.years[1]}]`,
    w.lang && LANG[w.lang] && `language:${LANG[w.lang]}`,
  ].filter(Boolean).join(' ');
  if (!q) return [];
  const rows = await search({ q, sort: 'readinglog', limit: '16', ...(w.lang ? { lang: w.lang } : {}) }, signal);
  const code = w.lang && LANG[w.lang];
  return rows
    .filter((r) => r.author_name?.length)
    // Asked for a language, only what has an edition in it, with the title and the cover of that edition.
    .filter((r) => !code || r.editions?.docs[0]?.language?.includes(code))
    .map((r) => (code ? { ...readable(r), cover: r.editions?.docs[0]?.cover_i } : readable(r)));
}

export const coverUrl = (id: number, size: 'S' | 'M' | 'L' = 'M') => `https://covers.openlibrary.org/b/id/${id}-${size}.jpg`;
export const mayAsk = () => settings.get().catalog && (typeof navigator === 'undefined' || navigator.onLine !== false);
