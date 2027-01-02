import type { Block, BlockType, PdfLine } from '../types';
import { OPENING, PART, SECTION } from './parts';

/**
 * Turns the loose text fragments of a PDF into headings and paragraphs in reading order.
 * PDFs only store "draw these letters here", so everything else has to be worked out.
 */

export interface TextItem {
  str: string;
  x: number;
  /** Top of the text, measured from the top of the page. */
  y: number;
  w: number;
  /** Font size. */
  h: number;
  bold?: boolean;
}

export interface PageItems {
  page: number;
  width: number;
  height: number;
  items: TextItem[];
}

interface Line {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  bold: boolean;
  /** The calls to footnotes that were left out of it, and where they were. */
  calls?: { at: number; mark: string }[];
  /** The small raised marks it begins with. That of the next line may have come with them. */
  raised?: string[];
}

const median = (v: number[]) => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
};

const CALL = /^[\s(]*[\d*†‡§¶,\s]*[)\s]*$/;

/** The small raised number that points to a footnote. Powers and units are left alone: 10⁶, x², km². */
const isCall = (i: TextItem, size: number, base: number, before: string, beside: (TextItem | undefined)[]) =>
  i.h < size * 0.82 && base - (i.y + i.h) > size * 0.12 && CALL.test(i.str) &&
  // An exponent such as 0.5 may come in pieces.
  !beside.some((o) => o && o.h < size * 0.82 && !CALL.test(o.str)) && /(?:\p{L}{3}|[.,;:)\]”»"’?!%])\s*$/u.test(before);

/** Joins fragments that sit on the same baseline, leaving separate columns apart. */
export function buildLines(p: PageItems): Line[] {
  const items = p.items.filter((i) => i.str.trim() && i.h > 0).sort((a, b) => a.y + a.h - (b.y + b.h) || a.x - b.x);
  const rows: TextItem[][] = [];
  for (const it of items) {
    const base = it.y + it.h;
    let row: TextItem[] | undefined;
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 4; i--) {
      const r = rows[i];
      const big = r.reduce((a, b) => (b.h > a.h ? b : a));
      const tol = Math.max(big.h, it.h) * 0.45;
      if (Math.abs(big.y + big.h - base) < tol) {
        row = r;
        break;
      }
    }
    if (row) row.push(it);
    else rows.push([it]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let cur: TextItem[] = [];
    const flush = () => {
      if (!cur.length) return;
      const size = Math.max(...cur.map((i) => i.h));
      let text = '';
      let end = cur[0].x;
      let boldChars = 0;
      const calls: { at: number; mark: string }[] = [];
      let heads = 0;
      while (heads < cur.length && cur[heads].h < size * 0.82 && /^[\d*†‡§¶]+$/.test(cur[heads].str.trim())) heads++;
      const raised = cur.slice(0, heads).map((i) => i.str.trim());
      const large = cur.find((i) => i.h === size)!;
      for (const [n, i] of cur.entries()) {
        if (isCall(i, size, large.y + large.h, text, [cur[n - 1], cur[n + 1]])) {
          const at = text.replace(/\s+/g, ' ').trim().length;
          for (const mark of i.str.replace(/[\s()]/g, '').split(',')) if (mark) calls.push({ at, mark });
          end = Math.max(end, i.x + i.w);
          continue;
        }
        const gap = i.x - end;
        if (text && gap > size * 0.14 && !text.endsWith(' ') && !i.str.startsWith(' ')) text += ' ';
        text += i.str;
        if (i.bold) boldChars += i.str.replace(/\s/g, '').length;
        end = Math.max(end, i.x + i.w);
      }
      text = text.replace(/\s+/g, ' ').trim();
      if (text) {
        const x = cur[0].x;
        const y = Math.min(...cur.map((i) => i.y));
        lines.push({ page: p.page, x, y, w: end - x, h: size, text, bold: boldChars > text.replace(/\s/g, '').length * 0.95, ...(calls.length && { calls }), ...(raised.length && { raised }) });
      }
      cur = [];
    };
    for (const it of row) {
      if (cur.length) {
        const end = Math.max(...cur.map((i) => i.x + i.w));
        if (it.x - end > Math.max(it.h, cur[cur.length - 1].h) * 1.25) flush();
      }
      cur.push(it);
    }
    flush();
  }
  return lines;
}

/** Recursive XY-cut: columns first, then the widest horizontal gap. */
export function readingOrder(lines: Line[], pageWidth: number): Line[][] {
  if (lines.length < 2) return lines.length ? [lines] : [];
  const size = median(lines.map((l) => l.h)) || 10;

  const byX = [...lines].sort((a, b) => a.x - b.x);
  let right = byX[0].x + byX[0].w;
  let best: { at: number; gap: number } | null = null;
  for (let i = 1; i < byX.length; i++) {
    const gap = byX[i].x - right;
    if (gap > size * 0.7 && (!best || gap > best.gap)) {
      const L = byX.slice(0, i);
      const R = byX.slice(i);
      const wide = (g: Line[]) => Math.max(...g.map((l) => l.x + l.w)) - Math.min(...g.map((l) => l.x));
      if (L.length >= 3 && R.length >= 3 && wide(L) > pageWidth * 0.18 && wide(R) > pageWidth * 0.18) best = { at: i, gap };
    }
    right = Math.max(right, byX[i].x + byX[i].w);
  }
  if (best) return [...readingOrder(byX.slice(0, best.at), pageWidth), ...readingOrder(byX.slice(best.at), pageWidth)];

  const byY = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  let bottom = byY[0].y + byY[0].h;
  let cut: { at: number; gap: number } | null = null;
  for (let i = 1; i < byY.length; i++) {
    const gap = byY[i].y - bottom;
    if (gap > size * 0.55 && (!cut || gap > cut.gap)) cut = { at: i, gap };
    bottom = Math.max(bottom, byY[i].y + byY[i].h);
  }
  if (cut) return [...readingOrder(byY.slice(0, cut.at), pageWidth), ...readingOrder(byY.slice(cut.at), pageWidth)];
  const cols = looseColumns(lines, pageWidth);
  return cols ? cols.flatMap((c) => readingOrder(c, pageWidth)) : [byY];
}

/** Columns that a box, a drawing or a wide word steps over: nearly every line stays on its side. */
function looseColumns(lines: Line[], pageWidth: number): [Line[], Line[]] | null {
  if (lines.length < 12) return null;
  let best: { x: number; across: number } | null = null;
  for (const x of new Set(lines.map((l) => Math.round(l.x)))) {
    const L = lines.filter((l) => l.x + l.w <= x + 1);
    const R = lines.filter((l) => l.x >= x - 1);
    const across = lines.length - L.length - R.length;
    if (L.length < 5 || R.length < 5 || across > lines.length * 0.12 || (best && across >= best.across)) continue;
    const span = (g: Line[]) => [Math.min(...g.map((l) => l.y)), Math.max(...g.map((l) => l.y + l.h))];
    const [a, b] = [span(L), span(R)];
    const shared = Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
    const wide = (g: Line[]) => median(g.map((l) => l.w)) > pageWidth * 0.12;
    if (shared > Math.min(a[1] - a[0], b[1] - b[0]) * 0.6 && wide(L) && wide(R)) best = { x, across };
  }
  if (!best) return null;
  const left = lines.filter((l) => l.x + l.w / 2 < best.x);
  return left.length && left.length < lines.length ? [left, lines.filter((l) => !left.includes(l))] : null;
}

const normal = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/** Running headers, footers and page numbers: near an edge and repeated, or just a number. */
function dropFurniture(pages: { p: PageItems; lines: Line[] }[]): void {
  const seen = new Map<string, Set<number>>();
  const edge = (l: Line, p: PageItems) => l.y + l.h < p.height * 0.1 || l.y > p.height * 0.9;
  for (const { p, lines } of pages)
    for (const l of lines)
      if (edge(l, p)) {
        const k = normal(l.text);
        seen.set(k, (seen.get(k) ?? new Set()).add(p.page));
      }
  const need = pages.length < 4 ? 2 : Math.max(3, Math.min(8, Math.round(pages.length * 0.15)));
  for (const page of pages)
    page.lines = page.lines.filter((l) => {
      if (!edge(l, page.p)) return true;
      const k = normal(l.text);
      if (/^[-–—\s]*(?:p[aá]g(?:ina|e)?\.?\s*)?#(?:\s*(?:\/|de|of)\s*#)?[-–—\s]*$/.test(k)) return false;
      if (/^[ivxlc]{1,6}$/.test(k)) return false;
      return (seen.get(k)?.size ?? 0) < need;
    });
}

const ENDS = /[.!?…:;]["'”’»)\]]*(?:\s*\[?\d{1,3}\]?)?$/;
const BULLET = /^(?:[•◦▪■●○‣·∙]|[-–—]\s|\(?(?:\d{1,2}|[a-z])[.)]\s)/;

const CAPTION = /^(?:fig(?:ure|ura|\.)?|table|tabla|cuadro|gr[aá]fico|algorithm|algoritmo)\s*\d+\s*[.:]/i;
const LEADERS = /(?:\s?[.·…_]){5,}\s*(?:\d{1,4}|[ivxlc]{1,6})?\s*$/;

/** Printed tables of contents: rows of dots and page numbers that make no sense aloud. */
function dropContents(lines: Line[]): Line[] {
  if (lines.filter((l) => LEADERS.test(l.text)).length < 4) return lines;
  return lines.filter((l) => !LEADERS.test(l.text) && !/^[\d\s.]+$/.test(l.text));
}

/** Labels inside drawings, axis values and table cells: short pieces of text that are not sentences. */
function isScrap(p: Para, body: number): boolean {
  if (p.type !== 'p' || p.lines.length > 3 || p.size > body * 1.12) return false;
  const text = p.lines.map((l) => l.text).join(' ');
  if (CAPTION.test(text)) return false;
  if (!/\p{L}{2}/u.test(text)) return true;
  return p.size < body * 0.95 && text.length < 60 && !ENDS.test(text);
}

const NOTE = /^(?:\(\s?\d{1,3}\s?\)|\d{1,3}(?=\s?[\p{L}«"“(¿¡])|[*†‡§¶]+)\s*\S/u;

/** The notes at the foot of a column: each one with its mark and its lines. */
interface Foots {
  lines: Line[];
  notes: { mark: string; lines: Line[] }[];
}

/** Each note of a column begins with the next number, or with another sign. "12 de mayo" may also begin a line. */
function splitNotes(lines: Line[]): Foots['notes'] {
  const out: Foots['notes'] = [];
  let early: string | undefined;
  for (const l of lines) {
    const order = [...(l.raised ?? [])].sort((a, b) => Number(a) - Number(b));
    const next = Number(out[out.length - 1]?.mark) + 1;
    // Two in the same line: the second is that of the line below, whose number is as high as this line.
    if (order.length === 2 && Number(order[1]) === Number(order[0]) + 1 && (!out.length || Number(order[0]) === next)) {
      const cut = order.join('').length;
      if (l.text.replace(/\s/g, '').startsWith(l.raised!.join(''))) {
        out.push({ mark: order[0], lines: [{ ...l, text: l.text.replace(/^[\d\s]+/, '') || l.text.slice(cut) }] });
        early = order[1];
        continue;
      }
    }
    if (early && !l.raised) {
      out.push({ mark: early, lines: [l] });
      early = undefined;
      continue;
    }
    early = undefined;
    const m = NOTE.test(l.text) || (l.raised?.length === 1 && Number(l.raised[0]) === next) ? /^(?:\(\s?(\d{1,3})\s?\)|(\d{1,3})|([*†‡§¶]+))\s*/.exec(l.text) : null;
    const mark = m && (m[1] ?? m[2] ?? m[3]);
    const first = out[0]?.lines[0];
    const last = Number(out[out.length - 1]?.mark);
    if (mark && (!first || ((!first.raised || l.raised) && Math.abs(l.x - first.x) < l.h * 2.5 && (Number.isNaN(Number(mark)) || Number.isNaN(last) || Number(mark) === last + 1)))) {
      const cut = m[0].length;
      const skip = (l.w * cut) / l.text.length;
      out.push({ mark, lines: [{ ...l, text: l.text.slice(cut), x: l.x + skip, w: l.w - skip }] });
    } else out[out.length - 1]?.lines.push(l);
  }
  return out;
}

/** Footnotes would cut a sentence in half: small print at the foot of a column, under its text, that starts with a mark. */
function dropNotes(lines: Line[], body: number, height: number, feet: Foots[]): Line[] {
  const small = (l: Line) => l.h < body * 0.93;
  const out = new Set<Line>();
  for (const l of lines) {
    if (out.has(l) || !small(l) || l.y < height * 0.3 || !NOTE.test(l.text)) continue;
    const column = lines.filter((o) => o !== l && o.x < l.x + Math.max(l.w, 60) && o.x + o.w > l.x);
    const under = column.filter((o) => o.y > l.y);
    if (under.every(small) && column.some((o) => o.y < l.y && !small(o))) {
      const all = [l, ...under.filter((o) => !out.has(o)).sort((a, b) => a.y + a.h - b.y - b.h || a.x - b.x)];
      feet.push({ lines: all, notes: splitNotes(all) });
      for (const o of all) out.add(o);
    }
  }
  return out.size ? lines.filter((l) => !out.has(l)) : lines;
}

/** Some programs leave a gap after a ligature: "signifi cativa". It is closed when the whole word is found elsewhere. */
function mendLigatures(pages: { lines: Line[] }[]): void {
  const cut = /(\p{L}*(?:ffi|ffl|fi|fl)) (\p{Ll}+)/gu;
  const all = pages.flatMap((p) => p.lines);
  if (!all.some((l) => l.text.search(cut) >= 0)) return;
  const words = new Set(all.flatMap((l) => l.text.toLowerCase().match(/\p{L}*f[il]\p{L}+/gu) ?? []));
  for (const l of all) {
    const gone: number[] = [];
    l.text = l.text.replace(cut, (s, a: string, b: string, at: number) => {
      if (!words.has((a + b).toLowerCase())) return s;
      gone.push(at + a.length);
      return a + b;
    });
    for (const c of l.calls ?? []) c.at -= gone.filter((g) => g < c.at).length;
  }
}

interface Para {
  type: BlockType;
  lines: Line[];
  size: number;
}

function division(p: Para): BlockType | null {
  if (p.type[0] === 'h' || p.lines.length > 2) return null;
  const text = p.lines.map((l) => l.text).join(' ');
  if (text.length > 140) return null;
  if (OPENING.test(text)) return 'h2';
  // "Capítulo 5 trata de…" is a sentence; "CAPÍTULO 5" and "Capítulo 5. La llegada" are not.
  const words = text.split(' ').length;
  if (PART.test(text) && (words <= 2 || !ENDS.test(text)) && (words <= 2 || /^\S+\s\S+?[.:–—-]|^\S*\p{Lu}{4}/u.test(text))) return 'h2';
  return SECTION.test(text) && (words <= 3 || /^[^.:–—-]{4,60}[.:–—-]/u.test(text)) ? 'h3' : null;
}

function headingLevel(size: number, body: number): BlockType {
  return size > body * 1.6 ? 'h1' : size > body * 1.25 ? 'h2' : 'h3';
}

export function layoutPages(input: PageItems[]): Block[] {
  const pages = input.map((p) => ({ p, lines: buildLines(p) }));
  dropFurniture(pages);
  for (const page of pages) page.lines = dropContents(page.lines);
  mendLigatures(pages);

  const weights = new Map<number, number>();
  for (const { lines } of pages)
    for (const l of lines) {
      const k = Math.round(l.h * 2) / 2;
      weights.set(k, (weights.get(k) ?? 0) + l.text.length);
    }
  const body = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;

  const feet: Foots[] = [];
  for (const page of pages) page.lines = dropNotes(page.lines, body, page.p.height, feet);

  // Fonts called "Medium" and the like would turn a whole book into headings.
  let boldChars = 0;
  let allChars = 0;
  for (const { lines } of pages)
    for (const l of lines) {
      allChars += l.text.length;
      if (l.bold) boldChars += l.text.length;
    }
  const boldMeans = boldChars < allChars * 0.4;

  const paras: Para[] = [];
  for (const { p, lines } of pages) {
    const zones = readingOrder(lines, p.width);
    // The y-cut separates paragraphs that are really one column: measure the column as a whole.
    for (const zone of zones) {
      const peers = lines.filter((l) => l.x < Math.max(...zone.map((z) => z.x + z.w)) && l.x + l.w > Math.min(...zone.map((z) => z.x)));
      const right = Math.max(...peers.map((l) => l.x + l.w));
      const left = median(zone.map((l) => l.x));
      const steps = zone.slice(1).map((l, i) => l.y + l.h - (zone[i].y + zone[i].h)).filter((s) => s > 0);
      const lead = median(steps) || body * 1.25;
      let cur: Para | null = null;
      for (let i = 0; i < zone.length; i++) {
        const l = zone[i];
        const prev = zone[i - 1];
        const isHead =
          (l.h > body * 1.12 || (boldMeans && l.bold && l.h >= body * 0.95 && !ENDS.test(l.text))) && l.text.length < 160 && /\p{L}/u.test(l.text);
        const type: BlockType = isHead ? headingLevel(l.h, body) : BULLET.test(l.text) ? 'li' : 'p';
        let fresh = !cur || !prev;
        if (cur && prev) {
          const step = l.y + l.h - (prev.y + prev.h);
          const prevHead = cur.type[0] === 'h';
          if (isHead !== prevHead) fresh = true;
          else if (isHead) fresh = Math.abs(l.h - prev.h) > 1 || step > l.h * 2;
          else if (type === 'li' || CAPTION.test(l.text)) fresh = true;
          else if (step > lead * 1.4) fresh = true;
          else if (l.x > left + l.h * 0.8 && prev.x <= left + l.h * 0.5 && cur.type !== 'li' && ENDS.test(prev.text)) fresh = true;
          else if (ENDS.test(prev.text) && prev.x + prev.w < right - (right - left) * 0.18 && /^[\p{Lu}¿¡"“«\d]/u.test(l.text)) fresh = true;
        }
        if (fresh) {
          cur = { type, lines: [l], size: l.h };
          paras.push(cur);
        } else cur!.lines.push(l);
      }
    }
  }

  // Rejoin paragraphs cut by a column, a page or a stray gap.
  const joined: Para[] = [];
  for (const p of paras) {
    const part = division(p);
    if (part) {
      joined.push({ ...p, type: part });
      continue;
    }
    if (isScrap(p, body)) continue;
    let k = joined.length - 1;
    // Footnotes or captions may sit between the two halves.
    while (k > 0 && k > joined.length - 6 && (joined[k].size < body * 0.93 || CAPTION.test(joined[k].lines[0].text)) && p.size >= body * 0.93) k--;
    const prev = joined[k];
    const last = prev?.lines[prev.lines.length - 1];
    if (
      prev && last && p.type === 'p' && (prev.type === 'p' || prev.type === 'li') &&
      Math.abs(prev.size - p.size) < 1.2 && !ENDS.test(last.text) &&
      (/^[\p{Ll}(]/u.test(p.lines[0].text) || /\p{L}-$/u.test(last.text))
    )
      prev.lines.push(...p.lines);
    else joined.push(p);
  }

  const kept = joined.map((p) => ({ p, b: toBlock(p) })).filter(({ b }) => b.text);
  attach(kept, feet);
  return kept.map(({ b }) => b);
}

const LIKELY = /^(?:https?:\S+|www\.\S+|["'“‘«(¿¡]?\p{Lu}[\p{L}'’]*[\s,.:;](?=.*\p{Ll}{3}).*[.!?…)\]”»"’])$/u;

/** Or a few words of a sentence, which not every note ends with a full stop. The names in a drawing are not one, nor is a program. */
const isSaid = (t: string) => !/\p{L}\.\p{L}+\(|\(\)/u.test(t) && (LIKELY.test(t) || (t.length < 400 && /^["'“‘«(¿¡]?\p{Lu}[\p{L}'’]*[\s,.:;]/u.test(t) && !/[{}=<>|\\_]|;$/.test(t) && (t.match(/(?<![\p{L}\p{N}])\p{L}[\p{L}'’-]*(?![\p{L}\p{N}])/gu)?.length ?? 0) >= 4 && /\s\p{Ll}{2,}(?!\p{L})/u.test(t)));

/** Puts each note with the paragraph that calls it or, if the call was not recognised, with the last one of its column. */
function attach(all: { p: Para; b: Block }[], feet: Foots[]) {
  const onPage = new Map<number, { p: Para; b: Block; l: Line; at: PdfLine }[]>();
  for (const { p, b } of all)
    for (const [i, l] of p.lines.entries()) {
      const at = b.lines![i];
      onPage.set(l.page, [...(onPage.get(l.page) ?? []), { p, b, l, at }]);
    }
  const used = new Set<object>();
  for (const { lines, notes } of feet) {
    const page = onPage.get(lines[0].page) ?? [];
    const [left, right] = [Math.min(...lines.map((l) => l.x)), Math.max(...lines.map((l) => l.x + l.w))];
    const inside = (l: Line) => l.x < right && l.x + l.w > left;
    const text = page.filter((x) => x.b.type[0] !== 'h');
    const own = text.filter((x) => inside(x.l) && x.l.y < lines[0].y);
    const end = (own.length ? own : text.length ? text : page).slice(-1)[0];
    for (const n of notes) {
      const { text: said, lines: where } = toBlock({ type: 'p', lines: n.lines, size: n.lines[0].h });
      if (!/[\p{L}\p{N}]/u.test(said)) continue;
      const calls = page.flatMap((x) => (x.l.calls ?? []).filter((c) => c.mark === n.mark && !used.has(c)).map((c) => ({ ...x, c })));
      const call = calls.find((x) => inside(x.l)) ?? calls[0];
      const home = call ?? end;
      // Without a call it may be a piece of a listing or of a drawing.
      if (!home || (!call && !isSaid(said))) continue;
      if (call) used.add(call.c);
      // The dot of a list is not in its text.
      const cut = call && call.p.type === 'li' && call.l === call.p.lines[0] ? call.l.text.length - (call.at.to - call.at.from) : 0;
      const at = call ? Math.max(call.at.from, Math.min(call.at.to, call.at.from + call.c.at - Math.max(0, cut))) : home.b.text.length;
      (home.b.foot ??= []).push({ at, text: said, lines: where });
    }
  }
  for (const { b } of all) b.foot?.sort((a, c) => a.at - c.at);
}

function toBlock(p: Para): Block {
  let text = '';
  const lines: PdfLine[] = [];
  for (const l of p.lines) {
    let t = l.text;
    if (!text && p.type === 'li') t = t.replace(/^(?:[•◦▪■●○‣·∙]|[-–—]\s)\s*/, '');
    if (text) {
      if (/\p{Ll}[-\u00ad]$/u.test(text) && /^\p{Ll}/u.test(t)) {
        text = text.slice(0, -1);
        const prev = lines[lines.length - 1];
        if (prev) prev.to = text.length;
      } else if (!/[-–—/]$/.test(text) || /\s[-–—]$/.test(text)) text += ' ';
    }
    const from = text.length;
    text += t;
    lines.push({ page: l.page, x: l.x, y: l.y, w: l.w, h: l.h, from, to: text.length });
  }
  return { type: p.type, text, lines };
}

/** Rectangles that cover a character range, for drawing over the original page. */
export function rectsFor(lines: PdfLine[] | undefined, from: number, to: number) {
  const out: { page: number; x: number; y: number; w: number; h: number }[] = [];
  for (const l of lines ?? []) {
    const a = Math.max(from, l.from);
    const b = Math.min(to, l.to);
    if (b <= a) continue;
    const len = Math.max(1, l.to - l.from);
    out.push({ page: l.page, x: l.x + (l.w * (a - l.from)) / len, y: l.y, w: (l.w * (b - a)) / len, h: l.h });
  }
  return out;
}
