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
const TITLE = /^\W*(?:(?:foot|end)?notes?|notas?(?: (?:a|al) pie(?: de p[áa]gina)?| finales)?|anmerkungen|fu[ßs]+noten|note|notes de bas de page|notas de rodap[ée])\W*$/i;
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

/** Whether the number is stuck to the word before it, as no reference to a chapter is. That of a verse is next to another number: "Juan 3:16". */
function stuck(a: Element): boolean {
  const top = box(a);
  for (let n: Node = a; n !== top && n.parentNode; n = n.parentNode) for (let p = n.previousSibling; p; p = p.previousSibling) if (p.textContent) return /(?:\p{L}{5}\.|\p{L}[,;!?)\]]*|[»”"’])$/u.test(p.textContent);
  return false;
}
/** A link that only goes back: it opens the note, or it is an arrow, or it says so. */
const goesBack = (a: Element) => {
  const t = a.textContent ?? '';
  return BACK.test(t) && (!follows(a) || !/[\d\p{L}]/u.test(t) || /\p{L}{3}/u.test(t));
};
const NOTED = /^_?(?:(?:foot|end|rear)?(?:note|nota)|fn|ftn|edn|footnote)s?[-_.:]?(?:[a-z]*[-_.:])?\d+/i;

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
      for (const a of all(copy, 'a')) if (/backlink/.test(says(a)) || (a.getAttribute('href')?.includes('#') && goesBack(a))) a.remove();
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

  interface Link { a: Element; from: string; mark: string; to: Element; path: string; sure: boolean; clear: boolean }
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
      if (to && to !== file!.body) {
        // A number with a link may also lead to a chapter or to a point of a list, which are part of the text.
        const clear = !!sup || !!a.querySelector('sup') || /^\s*[[{*†‡§¶]/.test(a.textContent ?? '') || named(a) || NOTED.test(id) || stuck(a);
        links.push({ a, from: path, mark, to, path: other, sure, clear });
      }
    }
  if (!links.length) return found;

  /** How many of those places there are in each element. */
  const counts = new Map<Element, number>();
  for (const to of new Set(links.map((l) => l.to))) for (let e: Element | null = to; e; e = e.parentElement) counts.set(e, (counts.get(e) ?? 0) + 1);
  const within = (x: Element) => counts.get(x) ?? 0;
  /** Those under a heading that says "Notes". */
  const listed = new Set<Element>();
  for (const { body } of files.values()) {
    let on = false;
    for (const x of all(body, 'h1, h2, h3, h4, h5, h6, p, [id], a[name]')) {
      const head = isHead(x);
      if (head || /^p$/i.test(x.tagName)) on = TITLE.test(flat(x)) || (on && !head);
      if (on && counts.has(x)) listed.add(x);
    }
  }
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
    const around = l.a.parentElement && !isBlock(l.a.parentElement) ? l.a.parentElement : null;
    for (const x of [l.a, ...all(l.a, '[id], [name]'), around, l.a.previousElementSibling, around?.previousElementSibling]) for (const id of [x?.id, x?.getAttribute('name')]) if (id) near.add(id);
    return note.some((n) => all(n, 'a[href*="#"]').some((b) => goesBack(b) && near.has(b.getAttribute('href')!.split('#')[1])));
  };
  const order = new Map<Element, Map<Element, number>>();
  const nth = (x: Element) => {
    const list = x.parentElement;
    if (!list || !/^li$/i.test(x.tagName) || !/^ol$/i.test(list.tagName)) return '';
    if (!order.has(list)) order.set(list, new Map(Array.from(list.children).filter((c) => /^li$/i.test(c.tagName)).map((c, i) => [c, i])));
    return String(Number(list.getAttribute('start') ?? 1) + order.get(list)!.get(x)!);
  };

  const taken = new Map<Element, { note: Element[]; l: Link }>();
  for (const l of links) {
    if (taken.has(l.to)) continue;
    const note = noteAt(l.to);
    if (!note.length || note.some((n) => n.contains(l.a) || found.bodies.has(n))) continue;
    const text = note.map(flat).join(' ');
    if (text.length > LONGEST || !(l.sure || note.some(isNote) || backTo(note, l) || ((l.clear || listed.has(l.to) || note.some(named)) && (starts(text, l.mark) || nth(note[0]) === l.mark)))) continue;
    const said = textOf(note, l.mark);
    if (!/[\p{L}\p{N}]/u.test(said)) continue;
    taken.set(l.to, { note, l });
    found.calls.set(l.a, said);
    for (const n of note) found.bodies.add(n);
  }

  // In a section of notes, what is between two of them is the rest of the first one.
  const places = new Map<Element, { note: Element[]; l: Link }[]>();
  for (const x of taken.values()) {
    const place = x.note[0].parentElement;
    if (!place) continue;
    if (!places.has(place)) places.set(place, []);
    places.get(place)!.push(x);
  }
  for (const [place, notes] of places) {
    const list = Array.from(place.children);
    const first = list.findIndex((x) => found.bodies.has(x));
    const last = list.length - 1 - [...list].reverse().findIndex((x) => found.bodies.has(x));
    const own = list.filter((x) => found.bodies.has(x)).length;
    const gaps = list.slice(first, last).filter((x) => !found.bodies.has(x));
    const before = list.slice(0, first).filter((x) => flat(x));
    if (own < 3 || !gaps.length || gaps.length > own / 2 || before.some((x) => !isHead(x) && flat(x).length > 60) || gaps.some((x) => isHead(x) || /^hr$/i.test(x.tagName) || all(x, 'a').some((a) => found.calls.has(a)))) continue;
    const rest = new Set(gaps);
    for (const { note, l } of notes) {
      const more: Element[] = [];
      for (let x = note[note.length - 1].nextElementSibling; x && rest.has(x); x = x.nextElementSibling) more.push(x);
      if (!more.length) continue;
      found.calls.set(l.a, textOf([...note, ...more], l.mark));
      for (const x of more) found.bodies.add(x);
    }
  }
  return found;
}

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
