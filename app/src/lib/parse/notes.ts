import type { Block, Chapter } from '../types';
import { BLOCKS, blocksFromHtml } from './html';

/**
 * Finds which links call a footnote, and which note each one calls. Every program writes them in its own way: the
 * newer ones say what they are, and with the rest it has to be told from the links that go back and forth between them.
 */

export interface Notes {
  /** What each call brings: the text of its note. */
  calls: Map<Element, string>;
  /** Where the notes are written, which is not read again after having been read at their calls. */
  bodies: Set<Element>;
}

export interface Page {
  path: string;
  body: Element;
}

const MARK = /^(?:\d{1,4}|[ivxl]{1,6}|[a-z]|[*†‡§¶]{1,4}|(?:note|nota|n)\.?\s?\d{1,4})$/i;
const BACK = /^(?:[\s()[\]]*(?:\d{1,4}|[a-z*†‡§¶]|[↩↑⏎⮐^←↵]|return|back|volver|regresar|retour|zurück)?[\s()[\]\ufe0e\ufe0f.]*)$/iu;
const PAGE = /^(?:page|pag|pg|p)[_-]?\d+$/i;
const LONGEST = 8000;

const all = (x: Element, q: string) => Array.from(x.querySelectorAll(q));
const flat = (x: { textContent: string | null }) => (x.textContent ?? '').replace(/\s+/g, ' ').trim();
const bare = (s: string) => s.replace(/[\s()[\]{}.:]/g, '');
/** What the file itself says that something is. */
const says = (x: Element) => `${x.getAttribute('epub:type') ?? x.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? ''} ${x.getAttribute('role') ?? ''}`;
const isNote = (x: Element) => /\b(?:footnote|endnote|rearnote|note)\b(?!s)/.test(says(x));
const isBlock = (x: Element) => BLOCKS.has(x.tagName.toUpperCase());
const isHead = (x: Element) => /^h[1-6]$/i.test(x.tagName);
const named = (x: Element) => /(?:^|[\s_-])(?:foot|end|rear)?(?:note|nota)s?(?:$|[\s_-])|footnote|endnote/i.test(x.getAttribute('class') ?? '');

const box = (x: Element): Element | null => {
  for (let e: Element | null = x; e; e = e.parentElement) if (isBlock(e)) return e;
  return null;
};

/** Whether something is written before it in its paragraph. A link back is the first thing of its note. */
function follows(a: Element): boolean {
  const top = box(a);
  for (let n: Node = a; n !== top && n.parentNode; n = n.parentNode) for (let p = n.previousSibling; p; p = p.previousSibling) if (/[\p{L}\p{N}]/u.test(p.textContent ?? '')) return true;
  return false;
}

const starts = (text: string, mark: string) => {
  const m = /^[\s([{]*(?:(?:note|nota|n)\.?\s?)?([\p{L}\d]{1,6}|[*†‡§¶]{1,4})(?![\p{L}\d])/iu.exec(text)?.[1];
  return !!m && m.toLowerCase() === mark.toLowerCase().replace(/^(?:note|nota|n)(?=\d)/, '');
};

/** The text of a note without its number and without the link that goes back. */
function textOf(bodies: Element[], mark: string): string {
  const text = bodies
    .flatMap((b) => {
      const copy = b.cloneNode(true) as Element;
      // Those of Word are left out of the text by their name.
      copy.removeAttribute('id');
      for (const a of all(copy, 'a')) if (/backlink/.test(says(a)) || (a.getAttribute('href')?.includes('#') && BACK.test(a.textContent ?? '') && (!follows(a) || !/[\d\p{L}]/u.test(a.textContent ?? '') || /\p{L}{3}/u.test(a.textContent ?? '')))) a.remove();
      return blocksFromHtml(copy);
    })
    .map((b) => b.text.replace(/\n/g, ' '))
    .join(' ');
  let t = text.replace(/\(\s*\)|\[\s*\]/g, ' ').trim();
  const head = /^[\s([{]*(?:(?:note|nota|n)\.?\s?)?(?:[\p{L}\d]{1,6}|[*†‡§¶]{1,4})[\s)\]}.:–—-]*(?=\S)/iu.exec(t)?.[0];
  if (head && starts(t, mark)) t = t.slice(head.length);
  t = t.replace(/[\s↩↑⏎⮐^←↵\ufe0e\ufe0f]+$/u, '').replace(/^[\s.:)\]]+/, '');
  // "[ The text ]", as in many old editions of Project Gutenberg.
  if (/^\[[^[\]]*\]$/.test(t)) t = t.slice(1, -1);
  return t.replace(/\s+/g, ' ').trim();
}

/** `resolve` says to which file a link goes, and `load` brings one that is not in the order of reading. */
export async function findNotes(pages: Page[], resolve: (from: string, href: string) => string, load?: (path: string) => Promise<Element | null>): Promise<Notes> {
  const found: Notes = { calls: new Map(), bodies: new Set() };
  const files = new Map<string, { body: Element; ids: Map<string, Element> }>();
  const index = (path: string, body: Element) => {
    const ids = new Map<string, Element>();
    for (const x of [body, ...all(body, '[id], a[name]')]) for (const id of [x.id, x.getAttribute('name')]) if (id && !ids.has(id)) ids.set(id, x);
    const file = { body, ids };
    files.set(path, file);
    return file;
  };
  for (const p of pages) index(p.path, p.body);

  interface Link { a: Element; from: string; mark: string; to: Element; path: string; sure: boolean }
  const links: Link[] = [];
  for (const { path, body } of pages)
    for (const a of all(body, 'a[href]')) {
      const href = a.getAttribute('href')!;
      const at = href.indexOf('#');
      if (at < 0 || /^[a-z][\w+.-]*:/i.test(href)) continue;
      const mark = bare(flat(a));
      const sup = a.closest('sup');
      const sure = [a, a.parentElement, sup].some((x) => x && /noteref/.test(says(x)));
      if (/backlink/.test(says(a)) || (!sure && !MARK.test(mark))) continue;
      let id = href.slice(at + 1);
      try {
        id = decodeURIComponent(id);
      } catch { /* as it is */ }
      if (!id || PAGE.test(id) || (!sure && !follows(a))) continue;
      const other = at ? resolve(path, href) : path;
      let file = files.get(other);
      if (!file && load) {
        const more = await load(other);
        if (more) file = index(other, more);
      }
      const to = file?.ids.get(id);
      if (to && to !== file!.body) links.push({ a, from: path, mark, to, path: other, sure });
    }
  if (!links.length) return found;

  const targets = new Set(links.map((l) => l.to));
  const within = (x: Element) => [x, ...all(x, '[id], a[name]')].filter((y) => targets.has(y)).length;
  /** The whole note, from the place where the link arrives. */
  const noteAt = (to: Element): Element[] => {
    let at: Element | null = to;
    for (let e: Element | null = to; e; e = e.parentElement) if (isNote(e) && isBlock(e)) return within(e) === 1 ? [e] : [];
    at = box(to);
    if (!at || isHead(at) || /^body$/i.test(at.tagName)) return [];
    for (let up = at.parentElement; up && !/^body$/i.test(up.tagName); up = up.parentElement) {
      if (within(up) !== 1) break;
      if (/^(?:li|aside|dd|td|tr)$/i.test(up.tagName) || (named(up) && !/s$/i.test(up.getAttribute('class') ?? ''))) at = up;
    }
    if (within(at) !== 1) return [];
    // Only the number is there, and the text comes in the next one.
    const next = at.nextElementSibling;
    if (flat(at).length < 7 && next && !isHead(next) && !within(next)) return [at, next];
    return [at];
  };
  const backTo = (note: Element[], l: Link) => {
    const near = new Set<string>();
    for (const x of [l.a, ...all(l.a, '[id], [name]'), l.a.parentElement, l.a.previousElementSibling, l.a.parentElement?.previousElementSibling]) for (const id of [x?.id, x?.getAttribute('name')]) if (id) near.add(id);
    return note.some((n) => all(n, 'a[href*="#"]').some((b) => near.has(b.getAttribute('href')!.split('#')[1])));
  };
  const nth = (x: Element) => {
    if (!/^li$/i.test(x.tagName) || !/^ol$/i.test(x.parentElement?.tagName ?? '')) return '';
    return String(Number(x.parentElement!.getAttribute('start') ?? 1) + Array.from(x.parentElement!.children).filter((c) => /^li$/i.test(c.tagName)).indexOf(x));
  };

  const taken = new Map<Element, Element[]>();
  for (const l of links) {
    if (taken.has(l.to)) continue;
    const note = noteAt(l.to);
    if (!note.length || note.some((n) => n.contains(l.a) || found.bodies.has(n))) continue;
    const text = note.map(flat).join(' ');
    if (text.length > LONGEST || !(l.sure || note.some(isNote) || starts(text, l.mark) || nth(note[0]) === l.mark || backTo(note, l))) continue;
    const said = textOf(note, l.mark);
    if (!/[\p{L}\p{N}]/u.test(said)) continue;
    taken.set(l.to, note);
    found.calls.set(l.a, said);
    for (const n of note) found.bodies.add(n);
  }

  // In a section of notes, what is between two of them is the rest of the first one.
  for (const place of new Set([...taken.values()].map((n) => n[0].parentElement))) {
    const list = place ? Array.from(place.children) : [];
    const first = list.findIndex((x) => found.bodies.has(x));
    const last = list.length - 1 - [...list].reverse().findIndex((x) => found.bodies.has(x));
    const own = list.filter((x) => found.bodies.has(x)).length;
    const gaps = list.slice(first, last).filter((x) => !found.bodies.has(x));
    const before = list.slice(0, first).filter((x) => flat(x));
    if (own < 3 || !gaps.length || gaps.length > own / 2 || before.some((x) => !isHead(x) && flat(x).length > 60) || gaps.some((x) => isHead(x) || /^hr$/i.test(x.tagName) || all(x, 'a').some((a) => found.calls.has(a)))) continue;
    for (const [to, note] of taken) {
      if (note[0].parentElement !== place) continue;
      const more: Element[] = [];
      for (let x = note[note.length - 1].nextElementSibling; x && gaps.includes(x); x = x.nextElementSibling) more.push(x);
      if (!more.length) continue;
      const l = links.find((y) => y.to === to && found.calls.has(y.a))!;
      found.calls.set(l.a, textOf([...note, ...more], l.mark));
      for (const x of more) found.bodies.add(x);
    }
  }
  return found;
}

const TITLE = /^\W*(?:(?:foot|end)?notes?|notas?(?: (?:a|al) pie(?: de p[áa]gina)?| finales)?|anmerkungen|fu[ßs]+noten|note|notes de bas de page|notas de rodap[ée])\W*$/i;

/** The heading over a list of notes that is not going to be read says nothing either. */
export function headNotes(chapters: Chapter[]): Chapter[] {
  for (const { blocks } of chapters) {
    if (!blocks.some((b) => b.apart)) continue;
    const head = (b: Block) => b.type[0] === 'h' || TITLE.test(b.text);
    const silent = blocks.flatMap((b, i) => {
      if (b.apart || !head(b)) return [];
      let any = false;
      for (const x of blocks.slice(i + 1)) {
        if (x.type[0] === 'h' && b.type[0] === 'h' && x.type <= b.type && !x.apart) break;
        if (x.apart) any = true;
        else if (!head(x)) return [];
      }
      return any ? [b] : [];
    });
    for (const b of silent) b.apart = true;
  }
  return chapters;
}
