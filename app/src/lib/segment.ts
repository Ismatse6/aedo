import { baseLang } from './lang';
import type { Block, PdfLine, Segment } from './types';

const MIN = 32;
const MAX = 320;

/** Abbreviations after which a full stop does not end the sentence. */
const ABBR = new RegExp(
  '(?:^|[\\s(«"“¿¡])(?:' +
    [
      'sr', 'sra', 'srta', 'sres', 'dr', 'dra', 'd', 'dña', 'prof', 'ud', 'uds', 'vd', 'vds', 'ej', 'p\\.\\s?ej', 'pág', 'págs', 'núm', 'art', 'cap',
      'vol', 'ed', 'fig', 'figs', 'ref', 'aprox', 'av', 'avda', 'tel', 'mr', 'mrs', 'ms', 'st', 'jr', 'vs', 'e\\.g', 'i\\.e', 'eq', 'no', 'al',
      'cf', 'ca', 'pp', 'p', 'a\\.\\s?c', 'd\\.\\s?c', 'ee\\.\\s?uu', 'mme', 'mlle', 'bzw', 'z\\.\\s?b', '\\p{Lu}',
    ].join('|') +
    ')\\.\\s*$',
  'iu',
);
/** These also appear at the end of sentences, so they only join when a lowercase letter or a digit follows. */
const SOFT = /(?:^|\s)(?:etc|no|al|d|p|st|ed|art|ref|cap|vol|a\.\s?c|d\.\s?c|ee\.\s?uu)\.\s*$/iu;

type Range = [number, number];

function rawSentences(text: string, lang: string): Range[] {
  const out: Range[] = [];
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    let seg: Intl.Segmenter;
    try {
      seg = new Intl.Segmenter(lang || 'es', { granularity: 'sentence' });
    } catch {
      seg = new Intl.Segmenter('es', { granularity: 'sentence' });
    }
    // The end of a verse is not the end of a sentence.
    for (const s of seg.segment(text.replace(/\n/g, ' '))) out.push([s.index, s.index + s.segment.length]);
  } else {
    const re = /[^.!?…]+(?:[.!?…]+["'”’»)\]]*\s*|$)/gu;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

function joinAbbreviations(text: string, ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    const prev = out[out.length - 1];
    if (prev) {
      const before = text.slice(prev[0], prev[1]);
      const next = text.slice(r[0], r[1]).trimStart();
      const continues = /^[\p{Ll}\d,;:)]/u.test(next);
      const initial = /(?:^|\s)\p{Lu}\.\s*$/u.test(before);
      if ((ABBR.test(before) && (!SOFT.test(before) || continues || initial)) || /^[\p{Ll},;:)]/u.test(next)) {
        prev[1] = r[1];
        continue;
      }
    }
    out.push([r[0], r[1]]);
  }
  return out;
}

function splitLong(text: string, [from, to]: Range): Range[] {
  if (to - from <= MAX) return [[from, to]];
  const out: Range[] = [];
  let start = from;
  while (to - start > MAX) {
    const window = text.slice(start, start + MAX);
    let cut = -1;
    for (const re of [/[;:]\s|[；：]/gu, /[,)—–]\s|[，、）]/gu, /\s/gu]) {
      let last = -1;
      for (const m of window.matchAll(re)) if (m.index! > MAX * 0.4) last = m.index! + m[0].length;
      if (last > 0) {
        cut = last;
        break;
      }
    }
    // Never through the middle of a character.
    if (cut < 0) cut = /[\ud800-\udbff]/.test(text[start + MAX - 1]) ? MAX - 1 : MAX;
    out.push([start, start + cut]);
    start += cut;
  }
  // Avoid leaving a couple of orphan words as the last piece.
  if (to - start < MIN && out.length) out[out.length - 1][1] = to;
  else out.push([start, to]);
  return out;
}

export function splitSentences(text: string, lang = 'es'): Range[] {
  const joined = joinAbbreviations(text, rawSentences(text, lang));
  const merged: Range[] = [];
  for (const r of joined) {
    const prev = merged[merged.length - 1];
    // Very short sentences sound abrupt on their own: keep them with their neighbour.
    if (prev && (prev[1] - prev[0] < MIN || r[1] - r[0] < MIN / 2) && r[1] - prev[0] <= MAX) prev[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  return merged
    .flatMap((r) => splitLong(text, r))
    .map(([a, b]): Range => {
      while (a < b && /\s/.test(text[a])) a++;
      while (b > a && /\s/.test(text[b - 1])) b--;
      return [a, b];
    })
    .filter(([a, b]) => b > a);
}

/** Some pages also use the format of code for poems, letters or plain text. */
const isCode = (b: Block) => b.type === 'code' && (b.text.match(/[{}()[\];=<>|$#\\/_*]|--/g)?.length ?? 0) > b.text.length * 0.03;

/** What is said before a footnote when the voice does not change. */
const LABEL: Record<string, string> = {
  es: 'Nota a pie de página', en: 'Footnote', fr: 'Note de bas de page', it: 'Nota a piè di pagina', pt: 'Nota de rodapé', de: 'Fußnote', ca: 'Nota a peu de pàgina', gl: 'Nota a rodapé', nl: 'Voetnoot', ja: '脚注', zh: '脚注',
};
export const footLabel = (lang: string) => LABEL[baseLang(lang)] ?? LABEL.en;

/**
 * Footnotes have their own places, after the last one of their paragraph: first what announces each one, and then its text.
 * They are far apart, so that the place of one does not depend on which others are read nor on how long they are.
 */
const APART = 1e6;
export const footStart = (b: Block, n: number): number => b.text.length + 2 + (b.foot?.[n]?.nth ?? n) * APART;
/** Which note of a paragraph with so many characters a place is in. Undefined: it is in its text. */
export const noteIn = (size: number, at: number): { nth: number; at: number } | undefined => {
  if (at <= size) return;
  const nth = Math.floor((at - size - 1) / APART);
  return { nth, at: at - size - 2 - nth * APART };
};
/** Where a stretch of a paragraph, or of one of its notes, is printed. */
export function printed(b: Block | undefined, s: Pick<Segment, 'from' | 'to' | 'foot'>): { lines?: PdfLine[]; from: number; to: number } {
  if (!b || s.foot === undefined) return { lines: b?.lines, from: s.from, to: s.to };
  const start = footStart(b, s.foot);
  return { lines: b.foot?.[s.foot]?.lines, from: s.from - start, to: s.to - start };
}

const callsIn = (b: Block, from: number, to: number) => {
  const calls = b.calls?.filter(([x, y]) => x >= from && y <= to).map(([x, y]): [number, number] => [x - from, y - from]);
  return calls?.length ? { calls } : {};
};

export function segmentBlocks(blocks: Block[], lang = 'es'): Segment[] {
  const out: Segment[] = [];
  blocks.forEach((b, block) => {
    const code = isCode(b) || undefined;
    const feet = b.foot ?? [];
    let foot = 0;
    /** The notes called up to there. */
    const lay = (upTo: number, after: number) => {
      for (; foot < feet.length && feet[foot].at <= upTo; foot++) {
        const start = footStart(b, foot);
        const more = { block, foot, after, ...(b.mute && { mute: true }) };
        out.push({ index: out.length, from: start - 1, to: start, text: footLabel(lang), label: true, ...more });
        for (const [x, y] of splitSentences(feet[foot].text, lang)) out.push({ index: out.length, from: start + x, to: start + y, text: feet[foot].text.slice(x, y), ...more });
      }
    };
    // Each one is said by a single voice.
    for (const { from: at, to: end, ...said } of b.talk ?? [{ from: 0, to: b.text.length }])
      for (const [x, y] of splitSentences(b.text.slice(at, end), lang)) {
        const [from, to] = [at + x, at + y];
        out.push({ index: out.length, block, from, to, text: b.text.slice(from, to), ...(code && { code }), ...(b.talk && { said }), ...(b.mute && { mute: true }), ...callsIn(b, from, to) });
        if (feet[foot]?.soon) lay(to, to);
      }
    lay(Infinity, b.text.length);
  });
  return out;
}

/** The place of a sentence, without its chapter. */
export const placeAt = (s: Pick<Segment, 'block' | 'from' | 'after'>) => ({ block: s.block, from: s.from, ...(s.after !== undefined && { after: s.after }) });

/** The sentence that contains a place, or the first one after it. */
export function segmentAt(segs: Segment[], p: { block: number; from: number; after?: number }): number {
  const inNote = segs.findIndex((s) => s.block === p.block && s.foot !== undefined && s.from <= p.from && s.to > p.from);
  if (inNote >= 0) return inNote;
  // In a note that is no longer read, the reading goes on where it would have gone after it: with the next note, or with the text.
  const at = p.after ?? p.from;
  const i = segs.findIndex((s) => s.block > p.block || (s.block === p.block && (s.foot === undefined ? s.to > at : p.after !== undefined && s.from > p.from)));
  // Without knowing where it was called from, the paragraph is not left behind.
  if (p.after === undefined) {
    let last = segs.length - 1;
    while (last >= 0 && (segs[last].block !== p.block || segs[last].foot !== undefined)) last--;
    if (last >= 0 && p.from > segs[last].to) return last;
  }
  return i < 0 ? Math.max(0, segs.length - 1) : i;
}

const HUGE = 4000;
const PARAGRAPH = 900;

/**
 * Some files are a single paragraph of a million letters, which no phone can lay out quickly.
 * They are divided where a sentence ends. The lines of a PDF point to places of the text, so those stay.
 */
export function divideHuge(blocks: Block[], lang = 'es'): Block[] {
  return blocks.flatMap((b) => {
    if (b.text.length <= HUGE || b.lines || b.type === 'code') return [b];
    const out: Block[] = [];
    let start = 0;
    const cut = (to: number) => {
      const piece = b.text.slice(start, to);
      const skip = piece.length - piece.trimStart().length;
      const foot = b.foot?.filter((f) => (f.at > start || !start) && (f.at <= to || to === b.text.length)).map((f) => ({ ...f, at: Math.max(0, Math.min(piece.trim().length, f.at - start - skip)) })).map((f) => (f.mark && f.mark > f.at ? { ...f, mark: undefined } : f));
      out.push({ type: out.length && b.type === 'li' ? 'p' : b.type, text: piece.trim(), ...(foot?.length && { foot }), ...(b.apart && { apart: true }) });
      start = to;
    };
    for (const [, to] of splitSentences(b.text, lang)) {
      const size = to - start;
      if ((size >= PARAGRAPH && /[.!?…。！？]["'»”’)\]]*$/.test(b.text.slice(to - 4, to))) || size >= PARAGRAPH * 3) cut(to);
    }
    if (b.text.slice(start).trim()) cut(b.text.length);
    return out;
  });
}

/** Silence after a sentence, in seconds: a narrator breathes between paragraphs and after a title. */
export function rest(segs: Segment[], i: number, blocks: Block[]): number {
  const next = segs[i + 1];
  if (!next) return 1.2;
  if (segs[i].label) return 0.45;
  // Before a note, and when going back to the text.
  if (next.label || (next.block === segs[i].block && next.foot !== segs[i].foot)) return blocks[segs[i].block].type[0] === 'h' ? 0.7 : 0.5;
  // A very long sentence is spoken in pieces: there the voice only takes a breath.
  const turns = next.block === segs[i].block && next.said?.turn !== segs[i].said?.turn;
  if (turns) return /[.!?…:;]["'»”’)\]\s—―–]*$/.test(segs[i].text) ? 0.25 : 0.12;
  if (next.block === segs[i].block) return /[.!?…:;]["'»”’)\]]*$/.test(segs[i].text.trimEnd()) ? 0.18 : 0.02;
  const a = blocks[segs[i].block].type;
  const b = blocks[next.block].type;
  if (a[0] === 'h') return 0.7;
  if (b[0] === 'h') return 0.9;
  return a === 'li' && b === 'li' ? 0.35 : 0.5;
}

export interface SpeakOptions {
  skipCitations: boolean;
  skipUrls: boolean;
  skipParens: boolean;
}

/** The text handed to the voice. Empty when there is nothing worth saying. */
export function speakable(text: string, o: SpeakOptions): string {
  let t = text;
  if (o.skipCitations) {
    t = t
      .replace(/\[\s*\d+(?:\s*[-–,;]\s*\d+)*\s*\]/g, '')
      .replace(/\((?:(?:véase|see|cf\.)\s+)?[^()]{0,120}?\p{Lu}[^()]{0,120}?,\s*(?:1[5-9]|20)\d\d[a-z]?(?:\s*[,:;][^()]{0,160})?\)/gu, '')
      // Not in units and powers: km², 10³.
      .replace(/(?<=\p{L}{4}|[.,;:)\]”»"’])[\u00b9\u00b2\u00b3\u2070-\u2079]+/gu, '');
  }
  if (o.skipUrls) t = t.replace(/\b(?:https?:\/\/|www\.)\S+?(?=[.,;:)\]]*(?:\s|$))/gi, '').replace(/\bdoi:\s*\S+/gi, '');
  // The addresses after the names of the authors. In "write to me at…" they are part of the sentence.
  if (o.skipUrls) t = t.replace(/(^|\S+)((?:[\s,;]+|^)(?:\{[^{}@]{1,120}\}|[\w.+-]+)@[\w-]+(?:\.[\w-]+)+)+[\s.,;]*$/gu, (m, before: string) => (/[:]$|^\p{Ll}{1,4}$/u.test(before) ? m : before));
  if (o.skipParens) t = t.replace(/\([^()]*\)/g, '');
  t = t
    .replace(/[\u00ad\u200b-\u200f\ufeff]/g, '')
    .replace(/[•◦▪■●○∗†‡]/g, ' ')
    // Between the cells of a table.
    .replace(/\s·\s/g, ', ')
    .replace(/([.\-_=*~·])\1{3,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

/** What is said of a sentence of the document. */
export const spoken = (s: Segment, o: SpeakOptions) => (s.mute || (s.code && o.skipUrls) ? '' : s.label ? `${s.text}.` : speakable(s.said ? undashed(bare(s, o)) : bare(s, o), o));

const bare = ({ text, calls }: Segment, o: SpeakOptions) => (o.skipCitations && calls ? calls.reduceRight((t, [x, y]) => t.slice(0, x).trimEnd() + t.slice(y), text) : text);

/** The dashes around a speech or a remark say who speaks, and there a change of voice already does. */
const undashed = (text: string) => text.replace(/^[\s—―–-]+[.,;:]?\s*/, '').replace(/\s*[—―–]\s*([.,;:…]*)\s*$/, '$1');

/**
 * Where each word falls in time, as fractions of the clip. It is an estimate based on
 * word length and punctuation: the clips are single sentences, so it cannot drift far.
 */
export function wordTimeline(text: string): { from: number; to: number; t0: number; t1: number }[] {
  const words: { from: number; to: number; w: number; pause: number }[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    const raw = m[0];
    const letters = raw.replace(/[^\p{L}\p{N}]/gu, '');
    const digits = (raw.match(/\d/g) ?? []).length;
    const pause = /[.!?…]["'”’»)]*$/.test(raw) ? 5 : /[,;:—–]["'”’»)]*$/.test(raw) ? 3 : 0;
    words.push({ from: m.index!, to: m.index! + raw.length, w: letters.length + digits * 3 + 1.2, pause });
  }
  if (words.length) words[words.length - 1].pause = 0;
  const total = words.reduce((s, x) => s + x.w + x.pause, 0) || 1;
  let t = 0;
  return words.map((x) => {
    const t0 = t / total;
    t += x.w;
    const t1 = t / total;
    t += x.pause;
    return { from: x.from, to: x.to, t0, t1 };
  });
}
