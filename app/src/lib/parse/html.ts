import type { Block, BlockType, Chapter, Foot, ParsedDoc } from '../types';
import { ParseError } from './errors';
import { findNotes, headNotes, type Notes } from './notes';
import { OPENING, PART } from './parts';

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'NAV', 'BUTTON', 'FORM', 'IFRAME', 'TEMPLATE', 'HEAD', 'AUDIO', 'VIDEO', 'CANVAS', 'RT', 'RP']);
export const BLOCKS = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'TABLE', 'THEAD',
  'TBODY', 'TR', 'FIGURE', 'FIGCAPTION', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'BODY', 'ADDRESS', 'DETAILS', 'SUMMARY',
]);

const BREAK = '\u2028';

/** Line breaks are kept in verse and addresses, and dropped where they only cut a paragraph. */
function lines(buf: string, type: BlockType): string {
  if (type === 'code') return buf.replaceAll(BREAK, '\n').replace(/[ \t\r]+$/gm, '').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
  const all = buf.split(BREAK).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const verse = (type === 'p' || type === 'quote') && all.length > 1 && all.every((l) => l.length < 90);
  return all.join(verse ? '\n' : ' ');
}

/** Walks the document and keeps its text as a flat list of blocks. `anchors` receives the block where each id starts. With `notes`, each one goes with the block that calls it. */
export function blocksFromHtml(root: Element, anchors?: Map<string, number>, notes?: Notes): Block[] {
  const out: Block[] = [];
  let buf = '';
  let feet: Foot[] = [];
  /** Inside the text of a note. */
  let inside = 0;
  const call = (el: Element, from = buf.length) => {
    const text = notes?.calls.get(el);
    if (text) feet.push({ at: buf.length, text, ...(buf.slice(from).trim() && { mark: from }) });
  };
  let type: BlockType = 'p';
  /** Inside a row of short cells: they are read together, even if each one is a paragraph. */
  let row = false;
  const flush = () => {
    const clean = (s: string) => (type === 'code' ? lines(s, type) : lines(s, type).replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, '').replace(/(?: · ){2,}|(?: ·){2,} /g, ' · '));
    const text = clean(buf);
    const upTo = (n: number) => Math.min(text.length, clean(buf.slice(0, n)).length);
    const foot = feet.map(({ mark, ...f }) => ({ ...f, at: upTo(f.at), ...(mark !== undefined && { mark: upTo(f.at) - upTo(mark) }) }));
    buf = '';
    feet = [];
    const last = out[out.length - 1];
    if (text) out.push({ type, text, ...(foot.length && { foot }), ...(inside && { apart: true }) });
    else if (foot.length && last) last.foot = [...(last.foot ?? []), ...foot.map((f) => ({ ...f, at: last.text.length }))];
  };
  const walk = (node: Node, ctx: BlockType) => {
    if (node.nodeType === 3) {
      buf += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    const id = anchors && (el.id || (tag === 'A' && el.getAttribute('name')));
    if (id && !anchors.has(id)) anchors.set(id, out.length + (BLOCKS.has(tag) && buf.trim() ? 1 : 0));
    if (SKIP.has(tag) || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return;
    if (tag === 'BR') {
      buf += BREAK;
      return;
    }
    if (tag === 'IMG') return;
    // Footnote markers would be read aloud as stray numbers.
    if ((tag === 'SUP' && /^\W*\d{1,3}\W*$/.test(el.textContent ?? '')) || /noteref/.test(el.getAttribute('epub:type') ?? '') || el.getAttribute('role') === 'doc-noteref') {
      for (const x of notes ? [el, ...Array.from(el.querySelectorAll('a'))] : []) call(x);
      return;
    }
    // Project Gutenberg wraps every book in its licence, which nobody wants read aloud.
    if (/^pg-(?:machine-)?(?:header|footer)$/.test(el.id)) return;
    // In its editions without pictures, the description of each one takes its place.
    if (tag === 'SPAN' && /^img_/.test(el.id)) return;
    // Word documents carry their footnotes at the end.
    if (tag === 'LI' && /^(?:foot|end)note-\d+$/.test(el.id)) return;
    const outer = row;
    if (tag === 'TR') row = (el.textContent?.length ?? 0) < 240 && !el.querySelector('table, ul, ol');
    const isBlock = BLOCKS.has(tag) && !(outer && (tag === 'P' || tag === 'DIV'));
    let next = ctx;
    if (/^H[1-6]$/.test(tag)) next = tag === 'H1' ? 'h1' : tag === 'H2' ? 'h2' : 'h3';
    else if (tag === 'LI') next = 'li';
    else if (tag === 'BLOCKQUOTE') next = 'quote';
    else if (tag === 'PRE') next = 'code';
    if (isBlock) {
      flush();
      type = next;
    }
    const from = buf.length;
    const note = isBlock && notes?.bodies.has(el) ? 1 : 0;
    inside += note;
    for (const c of Array.from(el.childNodes)) walk(c, next);
    if (!isBlock) call(el, from);
    if (isBlock) {
      flush();
      type = ctx;
      inside -= note;
    } else if (tag === 'TD' || tag === 'TH') buf += ' · ';
    else if (outer && (tag === 'P' || tag === 'DIV')) buf += ' ';
    row = outer;
  };
  walk(root, 'p');
  flush();
  return out;
}

export function chaptersFromBlocks(blocks: Block[], minHeads = 2): Chapter[] {
  for (const level of ['h1', 'h2'] as const) {
    const heads = blocks.flatMap((b, i) => (b.type === level ? [i] : []));
    if (heads.length < minHeads) continue;
    const starts = heads[0] === 0 ? heads : [0, ...heads];
    return starts.map((at, i) => ({
      title: blocks[at].type === level ? blocks[at].text : '',
      blocks: blocks.slice(at, starts[i + 1] ?? blocks.length),
    }));
  }
  return [{ title: '', blocks }];
}

const WIKI_NOISE =
  '.infobox, .navbox, .sidebar, .noprint, .mw-editsection, .reflist, .references, .reference, .toc, .catlinks, .hatnote, .ambox, .metadata, .gallery, .hlist, .thumbcaption, .listaref, .mw-indicators, #siteSub, #contentSub, #toc';
const WIKI_TAIL = /^(?:v[ée]ase tambi[ée]n|notas|referencias|notas y referencias|bibliograf[íi]a|enlaces externos|see also|notes|references|notes and references|further reading|bibliography|citations|sources|external links)$/i;

/** Lists of links to the same page: the contents of a long article or a law. */
function dropContents(dom: Document) {
  const size = (x: Element) => (x.textContent ?? '').replace(/\s+/g, '').length;
  const links = (x: Element) => Array.from(x.querySelectorAll('a[href^="#"]')).reduce((n, a) => n + size(a), 0);
  for (const list of dom.querySelectorAll('ul, ol')) {
    if (!list.isConnected || list.querySelectorAll('a[href^="#"]').length < 4 || links(list) < size(list) * 0.8) continue;
    let box: Element = list;
    while (box.parentElement && box.parentElement !== dom.body && links(box.parentElement) > size(box.parentElement) * 0.8) box = box.parentElement;
    box.remove();
  }
  // "Back to top" and the like, alone in their paragraph.
  for (const a of dom.querySelectorAll('p > a[href^="#"]:only-child')) if (size(a.parentElement!) === size(a) && size(a) < 16) a.parentElement!.remove();
}

const CONTENTS = /^(?:[íi]ndice(?: general| de (?:contenidos?|cap[íi]tulos|ilustraciones))?|contenidos?|tabla de (?:contenidos?|materias)|sumario|(?:table of |brief )?contents|list of illustrations|illustrations|inhalt(?:sverzeichnis)?|table des mati[èe]res|indice|sommario)[.:]?$/i;

/** The same in an e-book, where the links go to other files and the list may be a table or loose paragraphs. */
export function dropBookContents(body: Element) {
  const size = (x: Element) => (x.textContent ?? '').replace(/\s+/g, '').length;
  const inner = (x: Element) => Array.from(x.querySelectorAll('a[href]')).filter((a) => !/^[a-z][\w+.-]*:/i.test(a.getAttribute('href')!) && size(a));
  const line = (x: Element) => {
    const links = inner(x);
    // A row with a name and the number of its page.
    if (links.length === 1 && size(x) <= 140 && x.localName === 'tr' && /^[\divxlc]+$/i.test(links[0].textContent!.trim()) && x.textContent!.trim().endsWith(links[0].textContent!.trim())) return true;
    // Links made only of a number or an arrow belong to notes and indexes.
    if (!links.length || size(x) > 140 || !links.some((a) => /\p{L}/u.test(a.textContent!) && /[\p{L}\d]{2}|^\W*[IVXLC]+\W*$/u.test(a.textContent!))) return false;
    return links.reduce((n, a) => n + size(a), 0) >= size(x) * 0.8 || x.textContent!.trim().startsWith(links[0].textContent!.trim());
  };
  const drop = (all: Element[]) => {
    // Its title, just before it or just before the boxes it is in.
    let at: Element | null = all[0];
    while (at && at !== body && !at.previousElementSibling) at = at.parentElement;
    const title = at && at !== body ? at.previousElementSibling : null;
    if (title && CONTENTS.test(title.textContent!.replace(/\s+/g, ' ').trim())) title.remove();
    for (const x of all) x.remove();
  };
  for (const list of body.querySelectorAll('ul, ol, table')) {
    const units = Array.from(list.querySelectorAll('li, tr')).filter((x) => size(x) && !x.querySelector('li, tr'));
    if (body.contains(list) && units.filter(line).length >= Math.max(4, units.length * 0.8)) drop([list]);
  }
  // All of them in a row, or only their numbers: "Chapters: I, II, III, IV…"
  const numbers = /^(?:cap[íi]tulos?|chapters?|kapitel|chapitres?|capitoli)\W+(?:[IVXLC\d]+[\s,.·;–-]*){4,}$/i;
  for (const x of body.querySelectorAll('table, p, blockquote, pre, div')) {
    const links = inner(x);
    const share = links.reduce((n, a) => n + size(a), 0) / (size(x) || 1);
    if (body.contains(x) && ((links.length >= 4 && share >= 0.8) || numbers.test(x.textContent!.trim()))) drop([x]);
  }
  for (const box of new Set(Array.from(body.querySelectorAll('p, div'), (x) => x.parentElement!))) {
    let run: Element[] = [];
    let found = 0;
    let gap = 0;
    const close = () => {
      if (found >= 4) drop(run.slice(0, run.length - gap));
      run = [];
      found = gap = 0;
    };
    for (const x of Array.from(box.children)) {
      if (/^(?:p|div)$/i.test(x.tagName) && line(x) && !x.querySelector('h1, h2, h3, h4, h5, h6')) {
        run.push(x);
        found++;
        gap = 0;
      } else if (found && (/^(?:hr|br)$/i.test(x.tagName) || size(x) < 50) && gap < 2) {
        run.push(x); // "Part one", between the names of its chapters
        gap++;
      } else close();
    }
    close();
  }
}

/** Laws on the web mark their parts with the same heading as their articles. */
function promoteParts(blocks: Block[]) {
  if (blocks.some((b, i) => i && (b.type === 'h1' || b.type === 'h2'))) return;
  const parts = blocks.filter((b) => b.type === 'h3' && PART.test(b.text));
  if (parts.length < 3) return;
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type !== 'h3' || !(PART.test(b.text) || OPENING.test(b.text))) continue;
    b.type = 'h2';
    const next = blocks[i + 1];
    // "TÍTULO I" and its name come in two headings.
    if (PART.test(b.text) && b.text.split(' ').length <= 3 && next?.type === 'h3' && !/\d/.test(next.text) && !PART.test(next.text)) {
      b.text = `${b.text.replace(/\.$/, '')}. ${next.text}`;
      blocks.splice(i + 1, 1);
    }
  }
}

const CREDITS = /^(?:fuente de la imagen|pie de foto|cr[ée]dito de la imagen|image (?:source|caption|credit)|autor|t[íi]tulo del autor|fecha de publicaci[óo]n|tiempo de lectura|author|role|published|reading time)(?:,|:|\s\d)/i;
const TAIL =
  /^(?:im[áa]genes?|imagen de portada|fotos?|v[íi]a|m[áa]s informaci[óo]n|en [\p{Lu}][\p{L}\d ]{1,24}|images?|photos?|via)\s*\|\s|^(?:descarga (?:la|nuestra) .{0,20}app\b|tambi[ée]n puedes seguirnos|y no olvides suscribirte|suscr[íi]bete (?:a|aqu[íi])|subscribe to|sign up (?:for|to) our|follow us on)/iu;

/** Credits at the top and invitations at the bottom, which are not part of the article. */
function trimEnds(blocks: Block[]) {
  for (let i = Math.min(blocks.length, 12) - 1; i > 0; i--) if (blocks[i].text.length < 90 && CREDITS.test(blocks[i].text)) blocks.splice(i, 1);
  for (let i = blocks.length - 1; i > Math.max(1, blocks.length - 8); i--) if (TAIL.test(blocks[i].text)) blocks.splice(i, 1);
  // The name of the language over a piece of code.
  for (let i = blocks.length - 2; i > 0; i--) if (blocks[i + 1].type === 'code' && /^[a-z+#]{1,12}$/i.test(blocks[i].text)) blocks.splice(i, 1);
}

/** Leaves out of a web page what surrounds the article and makes no sense aloud. */
function tidy(dom: Document) {
  for (const x of dom.querySelectorAll('figcaption')) x.remove();
  dropContents(dom);
  if (!dom.querySelector('.mw-parser-output')) return;
  for (const x of dom.querySelectorAll(WIKI_NOISE)) x.remove();
  // Each heading comes in a box of its own, which would make it look like a menu.
  for (const x of dom.querySelectorAll('.mw-heading')) x.replaceWith(...x.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  for (const h of dom.querySelectorAll('h2')) {
    if (!WIKI_TAIL.test(h.textContent?.trim() ?? '')) continue;
    while (h.nextElementSibling && h.nextElementSibling.tagName !== 'H2') h.nextElementSibling.remove();
    h.remove();
  }
}

export async function parseHtml(html: string, name: string, readable: boolean): Promise<ParsedDoc> {
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const lang = dom.documentElement.lang || undefined;
  let title = dom.querySelector('meta[property="og:title"]')?.getAttribute('content') || dom.title || name;
  let author = dom.querySelector('meta[name="author"]')?.getAttribute('content') || undefined;
  let body: Element = dom.body;
  if (readable) {
    tidy(dom);
    const { Readability } = await import('@mozilla/readability');
    const art = new Readability(dom.cloneNode(true) as Document).parse();
    if (art?.content) {
      body = new DOMParser().parseFromString(art.content, 'text/html').body;
      title = art.title || title;
      author = art.byline || author;
    }
    // Page titles usually end with the name of the site: the heading has only the title.
    const head = Array.from(dom.querySelectorAll('h1'), (h) => h.textContent?.replace(/\s+/g, ' ').trim() ?? '').find((x) => x.length > 2 && title.startsWith(x));
    if (head) title = head;
    if (/wikimedia/i.test(author ?? '')) author = undefined;
    title = title.replace(/^(?:BOE-[A-Z]-\d{4}-\d+\s+|GitHub - [\w.-]+\/)/, '').replace(/(?<=^.{12,})\.$/, '');
  }
  const blocks = blocksFromHtml(body, undefined, readable ? undefined : await findNotes([{ path: '', body }], () => ''));
  if (readable) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (/^\[(?:\d*\]?|Bloque \d+: #\w+(?:-\d+)?\])$/.test(blocks[i].text)) {
        // A note number that the page left alone on its line.
        if (blocks[i].text === '[' && blocks[i + 1]) blocks[i + 1].text = `[${blocks[i + 1].text}`;
        blocks.splice(i, 1);
      }
    }
  }
  if (!blocks.length) throw new ParseError('empty');
  if (readable && blocks[0].text !== title) blocks.unshift({ type: 'h1', text: title });
  if (readable) {
    trimEnds(blocks);
    promoteParts(blocks);
  }
  return { title: title.trim(), author, lang, chapters: headNotes(chaptersFromBlocks(blocks, 3)) };
}
