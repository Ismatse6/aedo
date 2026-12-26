import type { DocForm, DocMeta, Group, Sort } from './types';
import type { Wish } from './catalog';
import { genreName, langName } from './i18n';
import { baseLang } from './lang';
import { Store } from './store';

export type Status = 'unread' | 'reading' | 'finished';
export interface Filter {
  q: string;
  favorite: boolean;
  /** With its audio on this device. */
  saved: boolean;
  status: Status[];
  forms: DocForm[];
  genres: string[];
  authors: string[];
  publishers: string[];
  tags: string[];
  langs: string[];
  years: [number, number] | null;
}

export const NONE: Filter = { q: '', favorite: false, saved: false, status: [], forms: [], genres: [], authors: [], publishers: [], tags: [], langs: [], years: null };
/** Outside the screen, so that it is still there when coming back from a book. */
export const view = new Store<{ filter: Filter }>({ filter: NONE });
export const setFilter = (f: Partial<Filter>) => view.set((v) => ({ filter: { ...v.filter, ...f } }));

export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export const statusOf = (d: DocMeta): Status => (d.finishedAt ? 'finished' : d.progress > 0.003 ? 'reading' : 'unread');

/** "Cervantes Saavedra, Miguel de" and "Miguel de Cervantes Saavedra" are the same person. */
export const authorKey = (a: string) => fold(a).replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1).sort().join(' ');

const some = <T>(wanted: T[], has: T[]) => !wanted.length || wanted.some((w) => has.includes(w));

export function matches(d: DocMeta, f: Filter): boolean {
  if (f.favorite && !d.favorite) return false;
  if (f.saved && !d.saved?.have) return false;
  if (!some(f.status, [statusOf(d)]) || !some(f.forms, [d.form ?? 'document']) || !some(f.genres, d.genres ?? []) || !some(f.tags, d.tags ?? [])) return false;
  if (!some(f.langs, [baseLang(d.lang)]) || !some(f.publishers, [d.publisher ?? ''])) return false;
  if (f.authors.length && !some(f.authors.map(authorKey), [authorKey(d.author ?? '')])) return false;
  if (f.years && !(d.year && d.year >= f.years[0] && d.year <= f.years[1])) return false;
  const q = fold(f.q.trim());
  if (!q) return true;
  const hay = fold([d.title, d.author, d.publisher, d.year, ...(d.tags ?? [])].filter(Boolean).join(' '));
  return q.split(/\s+/).every((w) => hay.includes(w));
}

export const active = (f: Filter) =>
  Number(f.favorite) + Number(f.saved) + f.status.length + f.forms.length + f.genres.length + f.authors.length + f.publishers.length + f.tags.length + f.langs.length + Number(!!f.years);

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
/** By surname, as on any shelf. */
export const surname = (a: string) => (a.includes(',') ? a : `${a.trim().split(/\s+/).pop()} ${a}`);
const last = (d: DocMeta) => Math.max(d.openedAt ?? 0, d.addedAt);

export function arrange(docs: DocMeta[], f: Filter, sort: Sort): DocMeta[] {
  const l = docs.filter((d) => matches(d, f)).sort((a, b) => last(b) - last(a));
  if (sort === 'title') return l.sort((a, b) => byText(a.title, b.title));
  // Those without the fact go last.
  if (sort === 'author') return l.sort((a, b) => Number(!a.author) - Number(!b.author) || byText(surname(a.author ?? ''), surname(b.author ?? '')) || (a.year ?? 0) - (b.year ?? 0));
  if (sort === 'year') return l.sort((a, b) => Number(!a.year) - Number(!b.year) || b.year! - a.year! || byText(a.title, b.title));
  return l;
}

const decadeOf = (d: DocMeta) => (d.year ? String(Math.floor(d.year / 10) * 10) : '');
const FORMS = ['book', 'paper', 'article', 'document'];
const STATUSES = ['reading', 'unread', 'finished'];

export interface Shelf { by: Group; key: string; docs: DocMeta[] }

/** Puts the documents on shelves, each one in the order they came. Those without the fact go on the last one, whose key is empty. */
export function shelve(docs: DocMeta[], group: Group, sort: Sort): Shelf[] {
  // Without shelves, sorting by author or year already makes some.
  const by = group !== 'none' ? group : sort === 'author' ? 'author' : sort === 'year' ? 'decade' : 'none';
  if (by === 'none') return docs.length ? [{ by, key: '', docs }] : [];
  // The same person may be written in several ways: the shelf has the first one.
  const names = new Map<string, string>();
  const author = (a: string) => names.get(authorKey(a)) ?? (names.set(authorKey(a), a), a);
  const keys = (d: DocMeta): string[] => {
    if (by === 'author') return [d.author ? author(d.author) : ''];
    if (by === 'genre') return [d.genres?.[0] ?? ''];
    if (by === 'form') return [d.form ?? 'document'];
    if (by === 'decade') return [decadeOf(d)];
    if (by === 'status') return [statusOf(d)];
    if (by === 'lang') return [baseLang(d.lang)];
    // It has been put under each of them on purpose.
    return d.tags?.length ? [...new Set(d.tags)] : [''];
  };
  const all = new Map<string, DocMeta[]>();
  for (const d of docs) for (const k of keys(d)) all.set(k, [...(all.get(k) ?? []), d]);
  const order: Record<Exclude<Group, 'none'>, (a: string, b: string) => number> = {
    author: (a, b) => byText(surname(a), surname(b)),
    genre: (a, b) => byText(genreName(a), genreName(b)),
    lang: (a, b) => byText(langName(a), langName(b)),
    tag: byText,
    decade: (a, b) => Number(b) - Number(a),
    form: (a, b) => FORMS.indexOf(a) - FORMS.indexOf(b),
    status: (a, b) => STATUSES.indexOf(a) - STATUSES.indexOf(b),
  };
  return [...all].map(([key, x]) => ({ by, key, docs: x })).sort((a, b) => Number(!a.key) - Number(!b.key) || order[by](a.key, b.key));
}

export interface Option { value: string; n: number }
const count = (values: (string | undefined)[]): Option[] => {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || byText(a.value, b.value));
};

/** What there is to choose from, with how many documents have each. */
export function options(docs: DocMeta[]) {
  const names = new Map<string, string>();
  for (const d of docs) if (d.author && !names.has(authorKey(d.author))) names.set(authorKey(d.author), d.author);
  return {
    status: count(docs.map(statusOf)),
    forms: count(docs.map((d) => d.form ?? 'document')),
    genres: count(docs.flatMap((d) => d.genres ?? [])),
    authors: count(docs.map((d) => d.author && names.get(authorKey(d.author)))),
    publishers: count(docs.map((d) => d.publisher)),
    tags: count(docs.flatMap((d) => d.tags ?? [])),
    langs: count(docs.map((d) => baseLang(d.lang))),
    decades: count(docs.map(decadeOf)).sort((a, b) => Number(b.value) - Number(a.value)),
  };
}

/** What to ask the catalogue for, when the filter describes a kind of book. */
export function wishOf(f: Filter, lang: string): Wish | null {
  if (f.forms.length && !f.forms.includes('book')) return null;
  if (!f.genres.length && !f.authors.length && !f.years) return null;
  return { author: f.authors[0], genre: f.genres[0], years: f.years ?? undefined, lang: f.langs[0] ?? lang };
}
