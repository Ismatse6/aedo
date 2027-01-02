import { findIsbn } from '../books';
import type { Chapter, Facts, ParsedDoc } from '../types';
import { ParseError } from './errors';
import { blocksFromHtml, dropBookContents } from './html';
import { findNotes, headNotes } from './notes';

const xml = (s: string, type: DOMParserSupportedType = 'application/xml') => new DOMParser().parseFromString(s, type);
const tags = (n: Document | Element, name: string) => Array.from(n.getElementsByTagNameNS('*', name));

function resolve(dir: string, href: string): string {
  let path = href.split('#')[0];
  try {
    path = decodeURIComponent(path);
  } catch { /* "100%.xhtml": as it is */ }
  const parts = (dir + path).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);

type Zip = import('jszip');

async function openEpub(data: ArrayBuffer) {
  const { default: JSZip } = await import('jszip');
  let zip: Zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new ParseError('broken');
  }
  const read = (p: string) => zip.file(p)?.async('string');
  const container = await read('META-INF/container.xml');
  const opfPath = container && tags(xml(container), 'rootfile')[0]?.getAttribute('full-path');
  const opfText = opfPath && (await read(opfPath));
  if (!opfPath || !opfText) throw new ParseError('broken');
  const opf = xml(opfText);
  const dir = dirOf(opfPath);
  const items = new Map(
    tags(opf, 'item').map((i) => [
      i.getAttribute('id')!,
      { path: resolve(dir, i.getAttribute('href') ?? ''), type: i.getAttribute('media-type') ?? '', props: i.getAttribute('properties') ?? '' },
    ]),
  );
  return { zip, read, opf, items };
}

type Epub = Awaited<ReturnType<typeof openEpub>>;

/** Title, author and the rest of its catalogue card. */
function credits(opf: Document) {
  const all = (n: string) => tags(opf, n).map((e) => e.textContent?.replace(/\s+/g, ' ').trim() ?? '').filter(Boolean);
  const publisher = all('publisher')[0];
  const gutenberg = /gutenberg/i.test(`${publisher} ${all('source')} ${all('rights')} ${all('identifier')}`);
  const isbn = all('identifier').map((i) => findIsbn(`ISBN ${i.replace(/^(?:urn:)?isbn:?\s*/i, '')}`)).find(Boolean);
  const dates = tags(opf, 'date').filter((e) => !/modification/i.test(e.getAttribute('opf:event') ?? '')).map((e) => Number(/\b(\d{4})\b/.exec(e.textContent ?? '')?.[1]));
  const year = dates.find((y) => y > 1400 && y <= new Date().getFullYear() + 1);
  const facts: Facts = {
    isbn,
    // The date of Project Gutenberg is that of the scan, not of the work.
    year: gutenberg ? undefined : year,
    publisher: gutenberg ? 'Project Gutenberg' : publisher,
    subjects: all('subject').flatMap((s) => s.split(/\s*(?:--|;|,(?= ))\s*/)),
  };
  return { title: all('title')[0], author: all('creator')[0], lang: all('language')[0], facts };
}

async function coverOf({ zip, opf, items }: Epub): Promise<Blob | undefined> {
  const id = tags(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const item = [...items.values()].find((i) => /cover-image/.test(i.props)) ?? (id ? items.get(id) : undefined);
  if (!item?.type.startsWith('image/')) return undefined;
  const buf = await zip.file(item.path)?.async('arraybuffer');
  return buf && new Blob([buf], { type: item.type });
}

/** Its card and its cover, without reading the text. */
export async function peekEpub(data: ArrayBuffer) {
  const book = await openEpub(data);
  return { ...credits(book.opf), front: '', cover: await coverOf(book) };
}

export async function parseEpub(data: ArrayBuffer, name: string, onProgress?: (f: number) => void): Promise<ParsedDoc> {
  const book = await openEpub(data);
  const { read, opf, items } = book;
  const enc = await read('META-INF/encryption.xml');
  // Font obfuscation also uses this file, so only encrypted chapters count as DRM.
  if (enc && tags(xml(enc), 'CipherReference').some((c) => /\.x?html?$/i.test(c.getAttribute('URI') ?? ''))) throw new ParseError('drm');

  /** What the table of contents says about each file: whole files or, after the #, places inside them. */
  const titles = new Map<string, { id: string; title: string }[]>();
  const entry = (from: string, href: string, label?: string | null) => {
    const title = label?.replace(/\s+/g, ' ').trim();
    if (!title) return;
    const p = resolve(dirOf(from), href);
    const id = decodeURIComponent(href.split('#')[1] ?? '');
    const list = titles.get(p) ?? [];
    if (!list.some((e) => e.id === id)) titles.set(p, [...list, { id, title }]);
  };
  const nav = [...items.values()].find((i) => /\bnav\b/.test(i.props));
  const ncx = [...items.values()].find((i) => i.type === 'application/x-dtbncx+xml');
  // Deeper levels are sections, too small to be a chapter each.
  const depth = (n: Element, name: string) => {
    let d = 0;
    for (let e = n.parentElement; e; e = e.parentElement) if (e.localName.toLowerCase() === name) d++;
    return d;
  };
  if (nav) {
    const doc = xml((await read(nav.path)) ?? '', 'text/html');
    const toc = doc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"]') ?? doc.querySelector('nav');
    for (const a of Array.from(toc?.querySelectorAll('a[href]') ?? [])) if (depth(a, 'ol') <= 2) entry(nav.path, a.getAttribute('href')!, a.textContent);
  }
  if (!titles.size && ncx)
    for (const pt of tags(xml((await read(ncx.path)) ?? ''), 'navPoint'))
      if (depth(pt, 'navpoint') < 2) entry(ncx.path, tags(pt, 'content')[0]?.getAttribute('src') ?? '', tags(pt, 'text')[0]?.textContent);

  const spine = tags(opf, 'itemref').filter((r) => r.getAttribute('linear') !== 'no');
  const bodyOf = (html: string) => {
    // XHTML allows self-closed tags such as <title/> that would swallow the page if read as HTML.
    let doc = xml(html, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length || !doc.querySelector('body')) doc = xml(html, 'text/html');
    return doc.querySelector('body');
  };
  // All of them before the text of any: the notes may be in another file.
  const pages: { path: string; body: Element }[] = [];
  for (let i = 0; i < spine.length; i++) {
    const item = items.get(spine[i].getAttribute('idref') ?? '');
    onProgress?.(((i + 1) / spine.length) * 0.8);
    if (!item || item === nav || !/html/.test(item.type)) continue;
    const html = await read(item.path);
    if (!html) continue;
    const body = bodyOf(html);
    // The app has its own table of contents, and nobody wants a hundred chapter names read aloud.
    if (!body) continue;
    dropBookContents(body);
    pages.push({ path: item.path, body });
  }
  const notes = await findNotes(pages, (from, href) => resolve(dirOf(from), href), async (path) => {
    const html = /html?$/i.test(path) && (await read(path));
    return html ? bodyOf(html) : null;
  });
  const chapters: Chapter[] = [];
  for (const { path, body } of pages) {
    const anchors = new Map<string, number>();
    const blocks = blocksFromHtml(body, anchors, notes);
    if (!blocks.length) continue;
    const marks = (titles.get(path) ?? [])
      .map((e) => ({ title: e.title, at: e.id ? (anchors.get(e.id) ?? 0) : 0 }))
      .filter((m) => m.at < blocks.length)
      .sort((a, b) => a.at - b.at)
      .filter((m, k, all) => !k || m.at !== all[k - 1].at);
    // Text that the table of contents does not mention continues the previous chapter.
    const head = blocks.slice(0, marks[0]?.at ?? blocks.length);
    if (head.length) {
      if (titles.size && chapters.length) chapters[chapters.length - 1].blocks.push(...head);
      else chapters.push({ title: head[0].type[0] === 'h' ? head[0].text : '', blocks: head });
    }
    marks.forEach((m, k) => chapters.push({ title: m.title, blocks: blocks.slice(m.at, marks[k + 1]?.at) }));
  }
  if (!chapters.length) throw new ParseError('empty');
  // Title pages split into title, author and publisher: a chapter needs something to read.
  const bare = (c?: Chapter) => c?.blocks.every((b) => b.type[0] === 'h');
  for (let i = chapters.length - 2; i >= 0; i--)
    if (bare(chapters[i]) && bare(chapters[i + 1])) chapters.splice(i, 2, { title: chapters[i].title, blocks: [...chapters[i].blocks, ...chapters[i + 1].blocks] });
  // A book opens on something to read, so the title page goes above the first real chapter.
  const size = (c: Chapter) => c.blocks.reduce((n, b) => n + b.text.length, 0);
  const first = chapters.findIndex((c) => size(c) >= 300);
  if (first > 0 && first <= 3) {
    const pages = chapters.slice(0, first).flatMap((c) => c.blocks);
    if (pages.reduce((n, b) => n + b.text.length, 0) < 300) chapters.splice(0, first + 1, { ...chapters[first], blocks: [...pages, ...chapters[first].blocks] });
  }

  headNotes(chapters);
  onProgress?.(1);
  const about = credits(opf);
  return { ...about, title: about.title ?? name, named: !about.title, chapters, cover: await coverOf(book) };
}
