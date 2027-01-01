import type { Mark } from './mp3';

/**
 * Just enough of the MP4 format for an audiobook: one track of AAC, its chapters, its cover and who wrote it. The sound
 * goes first and the tables at the end, so that it can be written as it is made, without having all of it in memory.
 */

export type Bytes = Uint8Array<ArrayBuffer>;
const utf8 = (s: string): Bytes => new TextEncoder().encode(s);
const ascii = (s: string): Bytes => Uint8Array.from(s, (c) => c.charCodeAt(0));
type Part = Bytes | number[] | string;

function cat(...parts: Part[]): Bytes {
  const all = parts.map((p) => (typeof p === 'string' ? ascii(p) : p));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const u8 = (n: number) => [n & 255];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
const zeros = (n: number) => new Array<number>(n).fill(0);
function list(n: number, f: (i: number) => number): Bytes {
  const v = new DataView(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) v.setUint32(i * 4, f(i));
  return new Uint8Array(v.buffer);
}
function box(type: string, ...parts: Part[]): Bytes {
  const body = cat(...parts);
  return cat(u32(body.length + 8), type, body);
}
const full = (type: string, version: number, flags: number, ...parts: Part[]) => box(type, u32(version * 2 ** 24 + flags), ...parts);
const MATRIX = [...u32(0x10000), ...zeros(12), ...u32(0x10000), ...zeros(12), ...u32(0x40000000)];

/** Before the sound, whose length is not known until it ends: `opening` is called again then. */
export const opening = (bytes: number): Bytes => cat(box('ftyp', 'M4B ', u32(0), 'M4B ', 'M4A ', 'mp42', 'isom'), u32(1), 'mdat', u64(bytes + 16));

export interface Audiobook {
  title: string;
  artist?: string;
  note: string;
  cover?: { data: Bytes; png: boolean };
  /** Seconds. */
  marks: Mark[];
  rate: number;
  /** What the decoder has to know (AudioSpecificConfig). */
  config: Bytes;
  /** The length in bytes of each packet, which all last the same. */
  sizes: ArrayLike<number>;
  /** Samples in each packet, and the ones at the beginning that are not of the book. */
  frame: number;
  delay: number;
}

/** As much of a text as fits in so many bytes, without leaving half a character. */
const fit = (s: string, most: number): Bytes => {
  let n = 0;
  let out = '';
  for (const c of s) {
    if ((n += utf8(c).length) > most) break;
    out += c;
  }
  return utf8(out);
};

/** Packets of sound in each piece of the table. */
const CHUNK = 64;
const MS = 1000;

/** What goes after the sound: the names of the chapters, which are one more track, and the tables. */
export function closing(o: Audiobook): { inside: Bytes; after: Bytes } {
  const start = opening(0).length;
  const n = o.sizes.length;
  const bytes = Array.prototype.reduce.call(o.sizes, (a, b) => (a as number) + (b as number), 0) as number;
  const seconds = Math.max(0, (n * o.frame - o.delay) / o.rate);
  const length = Math.round(seconds * MS);

  const marks = o.marks.length ? o.marks : [{ title: o.title, start: 0, end: seconds }];
  const from = marks.map((m, i) => (i ? Math.min(length, Math.round(m.start * MS)) : 0));
  const names = marks.map((m) => {
    const s = fit(m.title, 1000);
    // The last twelve say that it is UTF-8.
    return cat(u16(s.length), s, u32(12), 'encd', u32(0x100));
  });

  const offsets = (at: number[]) => (at.length && at[at.length - 1] > 0xffffffff ? full('co64', 0, 0, u32(at.length), at.flatMap(u64)) : full('stco', 0, 0, u32(at.length), list(at.length, (i) => at[i])));
  const pieces: number[] = [];
  let at = start;
  for (let i = 0; i < n; i++) {
    if (i % CHUNK === 0) pieces.push(at);
    at += o.sizes[i];
  }
  const tail = n % CHUNK;
  const runs = [...(n >= CHUNK ? [[1, CHUNK]] : []), ...(tail ? [[Math.floor(n / CHUNK) + 1, tail]] : [])];

  const head = (id: number, flags: number, volume: number) => full('tkhd', 0, flags, zeros(8), u32(id), u32(0), u32(length), zeros(8), u16(0), u16(id - 1), u16(volume), u16(0), MATRIX, zeros(8));
  const media = (scale: number, duration: number, kind: string, name: string, ...info: Bytes[]) =>
    box('mdia', (duration > 0xffffffff ? full('mdhd', 1, 0, zeros(16), u32(scale), u64(duration), u16(0x55c4), u16(0)) : full('mdhd', 0, 0, zeros(8), u32(scale), u32(duration), u16(0x55c4), u16(0))), full('hdlr', 0, 0, u32(0), kind, zeros(12), name, [0]), box('minf', ...info));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));

  const descriptor = (tag: number, body: Bytes) => cat(u8(tag), u8(body.length), body);
  const esds = full('esds', 0, 0, descriptor(3, cat(u16(0), u8(0), descriptor(4, cat([0x40, 0x15], zeros(3), zeros(8), descriptor(5, o.config))), descriptor(6, cat([2])))));
  const sound = box(
    'trak', head(1, 3, 0x100),
    // What the encoder adds at the beginning is not heard.
    box('edts', full('elst', 0, 0, u32(1), u32(length), u32(o.delay), u32(0x10000))),
    box('tref', box('chap', u32(2))),
    media(o.rate, n * o.frame, 'soun', 'Aedo', full('smhd', 0, 0, u32(0)), dinf, box(
      'stbl',
      full('stsd', 0, 0, u32(1), box('mp4a', zeros(6), u16(1), zeros(8), u16(1), u16(16), u32(0), u32(o.rate * 0x10000), esds)),
      full('stts', 0, 0, u32(1), u32(n), u32(o.frame)),
      full('stsc', 0, 0, u32(runs.length), runs.flatMap(([a, b]) => [...u32(a), ...u32(b), ...u32(1)])),
      full('stsz', 0, 0, u32(0), u32(n), list(n, (i) => o.sizes[i])),
      offsets(pieces),
    )),
  );
  const chapters = box(
    'trak', head(2, 2, 0),
    media(MS, length, 'text', 'Chapters', box('gmhd', full('gmin', 0, 0, u16(0x40), zeros(10)), box('text', MATRIX)), dinf, box(
      'stbl',
      full('stsd', 0, 0, u32(1), box('text', zeros(6), u16(1), zeros(44))),
      full('stts', 0, 0, u32(marks.length), marks.flatMap((_, i) => [...u32(1), ...u32((from[i + 1] ?? length) - from[i])])),
      full('stsc', 0, 0, u32(1), u32(1), u32(marks.length), u32(1)),
      full('stsz', 0, 0, u32(0), u32(marks.length), list(marks.length, (i) => names[i].length)),
      offsets([at]),
    )),
  );

  const item = (type: string, kind: number, value: Part) => box(type, box('data', u32(kind), u32(0), value));
  const tags = box(
    'ilst', item('\xa9nam', 1, utf8(o.title)), item('\xa9alb', 1, utf8(o.title)),
    ...(o.artist ? [item('\xa9ART', 1, utf8(o.artist)), item('aART', 1, utf8(o.artist))] : []),
    item('\xa9gen', 1, utf8('Audiobook')), item('\xa9cmt', 1, utf8(o.note)), item('stik', 21, u8(2)),
    ...(o.cover ? [item('covr', o.cover.png ? 14 : 13, o.cover.data)] : []),
  );
  // The same chapters, as other players look for them. This list only has room for 255.
  const old = marks.slice(0, 255);
  const chpl = full('chpl', 1, 0, u32(0), u8(old.length), ...old.flatMap((m, i) => {
    const s = fit(m.title, 255);
    return [u64(from[i] * 10000), u8(s.length), s];
  }));
  const moov = box(
    'moov', full('mvhd', 0, 0, zeros(8), u32(MS), u32(length), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(3)),
    sound, chapters, box('udta', chpl, full('meta', 0, 0, full('hdlr', 0, 0, u32(0), 'mdir', 'appl', zeros(9)), tags)),
  );
  const inside = cat(...names);
  if (at !== start + bytes) throw new Error('mp4');
  return { inside, after: moov };
}
