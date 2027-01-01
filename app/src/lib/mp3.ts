/** Just enough of the MP3 format to join the sentences of a book into one file, with its title and chapters. */

export interface Frames {
  data: Uint8Array;
  seconds: number;
  count: number;
  /** Samples in a second. */
  rate: number;
}

/** Leaves only the sound of a clip, without tags, and says how long it really lasts. */
export function frames(b: Uint8Array): Frames {
  let from = 0;
  let to = b.length;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) from = 10 + ((b[6] & 127) << 21) + ((b[7] & 127) << 14) + ((b[8] & 127) << 7) + (b[9] & 127);
  if (to - from > 128 && b[to - 128] === 0x54 && b[to - 127] === 0x41 && b[to - 126] === 0x47) to -= 128;
  let seconds = 0;
  let count = 0;
  let rate = 0;
  let first = true;
  for (let i = from; i + 4 <= to; ) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe6) !== 0xe2) break;
    const v1 = ((b[i + 1] >> 3) & 3) === 3;
    const kbps = (v1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[b[i + 2] >> 4];
    const freq = [44100, 48000, 32000][(b[i + 2] >> 2) & 3] / (v1 ? 1 : ((b[i + 1] >> 3) & 3) === 2 ? 2 : 4);
    if (!kbps || !freq) break;
    const size = Math.floor(((v1 ? 144000 : 72000) * kbps) / freq) + ((b[i + 2] >> 1) & 1);
    // The Xing/Info frame describes the length of its own clip only: it would mislead players.
    if (first && /Xing|Info/.test(String.fromCharCode(...b.subarray(i, Math.min(to, i + 64))))) from = i + size;
    else {
      seconds += (v1 ? 1152 : 576) / freq;
      count++;
      rate = freq;
    }
    first = false;
    i += size;
  }
  return { data: b.subarray(Math.min(from, to), to), seconds, count, rate };
}

export interface Mark {
  title: string;
  /** Seconds. */
  start: number;
  end: number;
}

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function cat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const frame = (id: string, body: Uint8Array) => cat(bytes(id), u32(body.length), [0, 0], body);

/** Two bytes for the order and two for each letter. */
function utf16(s: string): Uint8Array {
  const u = new Uint8Array(2 + s.length * 2);
  u.set([0xff, 0xfe]);
  for (let i = 0; i < s.length; i++) {
    u[2 + i * 2] = s.charCodeAt(i) & 255;
    u[3 + i * 2] = s.charCodeAt(i) >> 8;
  }
  return u;
}

/** ID3 2.3, the version every player understands. Its text is UTF-16, which is what the 1 says. */
const text = (id: string, s: string) => frame(id, cat([1], utf16(s)));
/** A comment has a language and an empty title before its text. */
const comment = (s: string) => frame('COMM', cat([1], bytes('und'), utf16('\0'), utf16(s)));

/**
 * A silent first frame with the real length of the file and a table to seek in it. Without it, players guess from the
 * bitrate, which here changes all the time. `points` are the seconds and bytes accumulated after each clip.
 */
export function index(sample: Uint8Array, count: number, points: [number, number][]): Uint8Array {
  const v1 = ((sample[1] >> 3) & 3) === 3;
  const mono = sample[3] >> 6 === 3;
  const freq = [44100, 48000, 32000][(sample[2] >> 2) & 3] / (v1 ? 1 : ((sample[1] >> 3) & 3) === 2 ? 2 : 4);
  // 128 kbps is index 9 in one version of the format and 12 in the other: room enough for the table.
  const out = new Uint8Array(Math.floor(((v1 ? 144000 : 72000) * 128) / freq));
  out.set([0xff, sample[1] | 1, ((v1 ? 9 : 12) << 4) | (sample[2] & 0x0c), sample[3]]);
  const [seconds, bytesTotal] = points[points.length - 1];
  const total = bytesTotal + out.length;
  const toc: number[] = [];
  let k = 0;
  for (let i = 0; i < 100; i++) {
    const at = (seconds * i) / 100;
    while (points[k][0] < at) k++;
    const [s0, b0] = k ? points[k - 1] : [0, 0];
    const [s1, b1] = points[k];
    const byte = out.length + b0 + ((b1 - b0) * (at - s0)) / Math.max(1e-6, s1 - s0);
    toc.push(Math.min(255, Math.floor((byte / total) * 256)));
  }
  out.set(cat(bytes('Xing'), u32(7), u32(count), u32(total), toc), 4 + (v1 ? (mono ? 17 : 32) : mono ? 9 : 17));
  return out;
}

/** The tag that goes at the beginning of the file. Chapters show up in podcast and audiobook players, and `note` as its comment. */
export function tag(o: { title: string; artist?: string; note: string; seconds: number; marks: Mark[] }): Uint8Array {
  const parts = [text('TIT2', o.title), text('TALB', o.title), text('TLEN', String(Math.round(o.seconds * 1000)))];
  if (o.artist) parts.push(text('TPE1', o.artist));
  parts.push(comment(o.note));
  const marks = o.marks.length > 1 ? o.marks.slice(0, 255) : [];
  if (marks.length) {
    parts.push(frame('CTOC', cat(bytes('toc\0'), [3, marks.length], ...marks.map((_, i) => bytes(`c${i}\0`)))));
    marks.forEach((m, i) =>
      parts.push(frame('CHAP', cat(bytes(`c${i}\0`), u32(Math.round(m.start * 1000)), u32(Math.round(m.end * 1000)), u32(0xffffffff), u32(0xffffffff), text('TIT2', m.title)))),
    );
  }
  const body = cat(...parts);
  const n = body.length;
  return cat(bytes('ID3'), [3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127], body);
}
