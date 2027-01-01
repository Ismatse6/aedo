import { CapacitorHttp } from '@capacitor/core';
import { shareTo } from './shared';
import { importEpub, library } from './library';
import { isNative } from './native';
import { extract } from './server';
import { activeServer, settings } from './settings';
import type { DocMeta } from './types';

/**
 * Project Gutenberg, more than seventy thousand books that are free to read. It only receives what someone writes in its
 * search box when they press the button, and the number of the book that they choose: it asks programs not to go through
 * its catalogue on their own.
 */
const SITE = 'https://www.gutenberg.org';
/** In bytes: a phone has the whole book in memory several times while it brings it, and the pictures of some are not worth that. */
const MUCH = 4e7;

export interface Found { id: number; title: string; author?: string; lang?: string }

/** Those with enough books to look among them. The catalogue writes them in English after the title. */
export const TONGUES = ['es', 'en', 'fr', 'de', 'it', 'pt', 'ca', 'nl', 'fi', 'sv', 'hu', 'pl', 'el', 'la', 'eo', 'zh', 'ja'] as const;
const names = () => {
  const n = new Intl.DisplayNames(['en'], { type: 'language' });
  return new Map(TONGUES.map((l) => [n.of(l)!, l as string]));
};

const tags = (n: Document | Element, name: string) => Array.from(n.getElementsByTagNameNS('*', name));
const words = (n: Element | undefined) => n?.textContent?.replace(/\s+/g, ' ').trim() || undefined;

async function feed(path: string, signal: AbortSignal): Promise<Document> {
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), 20000);
  const stop = () => slow.abort();
  signal.addEventListener('abort', stop);
  try {
    signal.throwIfAborted();
    const r = await fetch(SITE + path, { signal: slow.signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const doc = new DOMParser().parseFromString(await r.text(), 'application/xml');
    if (!tags(doc, 'feed').length) throw new Error('not a feed');
    return doc;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** Those that match, in turns. `next` is where the following turn begins, if there is one. */
export async function look(q: string, lang: string, from: number, signal: AbortSignal): Promise<{ books: Found[]; next?: number }> {
  const query = `${q.trim()}${lang && ` l.${lang}`}`;
  const doc = await feed(`/ebooks/search.opds/?${new URLSearchParams({ query, ...(from > 1 && { start_index: String(from) }) })}`, signal);
  const spoken = names();
  const books = tags(doc, 'entry').flatMap((e): Found[] => {
    // There are also authors and subjects among them.
    const id = /\/ebooks\/(\d+)\.opds$/.exec(words(tags(e, 'id')[0]) ?? '')?.[1];
    const title = words(tags(e, 'title')[0]);
    if (!id || !title) return [];
    const [, name, tongue] = /^(.+) \(([^()]+)\)$/.exec(title) ?? [];
    const spokenIn = spoken.get(tongue);
    return [{ id: Number(id), title: spokenIn ? name : title, author: words(tags(e, 'content')[0]), lang: spokenIn ?? (lang || undefined) }];
  });
  const more = tags(doc, 'link').some((l) => l.getAttribute('rel') === 'next');
  return { books, next: more ? from + 25 : undefined };
}

const pageOf = (id: number) => `${SITE}/ebooks/${id}`;
/** The one that is already in the library. */
export const mineOf = (id: number, docs = library.get().docs) => docs.find((d) => d.source === pageOf(id));

/** The browser may not read its files: a phone with the app can, and otherwise the server of the person brings them. */
export const mayBring = (s = settings.get()) => isNative || activeServer(s)?.kind === 'aedo';

export class NoEpub extends Error {}

export async function bring(b: Found, signal: AbortSignal): Promise<DocMeta> {
  const old = mineOf(b.id);
  if (old) return old;
  const doc = await feed(`/ebooks/${b.id}.opds`, signal);
  const all = tags(doc, 'link')
    .filter((l) => l.getAttribute('type') === 'application/epub+zip')
    .map((l) => ({ url: l.getAttribute('href') ?? '', size: Number(l.getAttribute('length')) || 0 }))
    .filter((l) => l.url.startsWith(`${SITE}/`));
  const fit = all.filter((l) => l.size <= MUCH);
  const links = (fit.length ? fit : all.sort((a, b) => a.size - b.size).slice(0, 1)).map((l) => l.url);
  // The newest kind, which has its chapters better marked.
  const url = links.find((h) => h.includes('epub3')) ?? links.find((h) => h.endsWith('.images')) ?? links[0];
  if (!url) throw new NoEpub();
  const data = await file(url);
  signal.throwIfAborted();
  // With its title as the name of the file, it would seem that it has no other, and the catalogue would put its own.
  return importEpub(data, `pg${b.id}.epub`, b.title, pageOf(b.id), signal, shareTo());
}

async function file(url: string): Promise<string> {
  if (isNative) {
    const r = await CapacitorHttp.get({ url, responseType: 'blob', connectTimeout: 20000, readTimeout: 60000 });
    if (r.status !== 200 || typeof r.data !== 'string') throw new Error(`HTTP ${r.status}`);
    return r.data;
  }
  const r = (await extract(activeServer(settings.get())!, url, 100000)) as { file?: string; mime?: string };
  if (!r.file || !r.mime?.includes('epub')) throw new Error('not a book');
  return r.file;
}
