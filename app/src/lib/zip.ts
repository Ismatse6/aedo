/**
 * Just enough of ZIP to keep a whole library in one file without ever having all of it in memory: each entry is handed
 * to the browser as it is made, and read on its own. Any other program opens what comes out of here.
 */

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const BIG = 0xffffffff;
/** Little-endian fields, of 2, 4 or 8 bytes. */
function pack(...f: [size: 2 | 4 | 8, value: number][]): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(f.reduce((n, [s]) => n + s, 0));
  const v = new DataView(b.buffer);
  let at = 0;
  for (const [s, n] of f) {
    if (s === 2) v.setUint16(at, n, true);
    else if (s === 4) v.setUint32(at, n, true);
    else v.setBigUint64(at, BigInt(n), true);
    at += s;
  }
  return b;
}

const through = async (b: Uint8Array<ArrayBuffer>, s: GenericTransformStream, most = Infinity): Promise<Uint8Array<ArrayBuffer>> => {
  const r = (new Blob([b]).stream().pipeThrough(s) as ReadableStream<Uint8Array<ArrayBuffer>>).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    n += value.length;
    if (n > most) throw new Error('zip');
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
};

/** Older browsers keep it as it is. */
async function squeeze(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const out = await through(b, new CompressionStream('deflate-raw'));
    return out.length < b.length ? out : null;
  } catch {
    return null;
  }
}

export class ZipWriter {
  private parts: Blob[] = [];
  private dir: Uint8Array<ArrayBuffer>[] = [];
  private n = 0;
  /** `at`: what goes before, only to test files too long to be made in a test. */
  constructor(private at = 0) {}

  /** `tight`: it is worth compressing. Pictures and PDF already are. */
  async add(name: string, data: Uint8Array<ArrayBuffer>, tight = false) {
    const small = tight ? await squeeze(data) : null;
    const id = new TextEncoder().encode(name);
    const body = small ?? data;
    // 1980-01-01: what matters of when it was made is inside.
    const common = pack([2, 0x0800], [2, small ? 8 : 0], [2, 0], [2, 33], [4, crc32(data)], [4, body.length], [4, data.length], [2, id.length]);
    this.parts.push(new Blob([pack([4, 0x04034b50], [2, 20]), common, pack([2, 0]), id, body]));
    const far = this.at >= BIG;
    const extra = far ? pack([2, 1], [2, 8], [8, this.at]) : new Uint8Array(0);
    this.dir.push(pack([4, 0x02014b50], [2, far ? 45 : 20], [2, far ? 45 : 20]), common, pack([2, extra.length], [2, 0], [2, 0], [2, 0], [4, 0], [4, far ? BIG : this.at]), id, extra);
    this.at += 30 + id.length + body.length;
    this.n++;
  }

  end(type = 'application/zip'): Blob {
    const { n } = this;
    const size = this.dir.reduce((s, b) => s + b.length, 0);
    const big = this.at >= BIG || n >= 0xffff;
    const tail = big
      ? [pack([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, n], [8, n], [8, size], [8, this.at]), pack([4, 0x07064b50], [4, 0], [8, this.at + size], [4, 1])]
      : [];
    return new Blob([...this.parts, ...this.dir, ...tail, pack([4, 0x06054b50], [2, 0], [2, 0], [2, big ? 0xffff : n], [2, big ? 0xffff : n], [4, size], [4, big ? BIG : this.at], [2, 0])], { type });
  }
}

interface Entry {
  method: number;
  crc: number;
  packed: number;
  size: number;
  at: number;
}

/** No single thing of a library is this long, and there are not this many. A file that says so is only after filling the memory. */
const MOST = 1e9;
const MANY = 500_000;
const DIR = 1e8;

export class ZipReader {
  private constructor(
    private file: Blob,
    private entries: Map<string, Entry>,
  ) {}

  static async open(file: Blob): Promise<ZipReader> {
    const view = async (from: number, to: number) => new DataView(await file.slice(Math.max(0, from), to).arrayBuffer());
    const from = Math.max(0, file.size - 66000);
    const tail = await view(from, file.size);
    let i = tail.byteLength - 22;
    while (i >= 0 && tail.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) throw new Error('zip');
    let n = tail.getUint16(i + 10, true);
    let size = tail.getUint32(i + 12, true);
    let at = tail.getUint32(i + 16, true);
    if (i >= 20 && tail.getUint32(i - 20, true) === 0x07064b50) {
      const where = Number(tail.getBigUint64(i - 12, true));
      const z = await view(where, where + 56);
      if (z.byteLength < 56 || z.getUint32(0, true) !== 0x06064b50) throw new Error('zip');
      [n, size, at] = [32, 40, 48].map((k) => Number(z.getBigUint64(k, true)));
    }
    if (at + size > file.size || size > DIR || n > MANY) throw new Error('zip');
    const d = await view(at, at + size);
    const entries = new Map<string, Entry>();
    for (let p = 0, k = 0; k < n; k++) {
      if (p + 46 > d.byteLength || d.getUint32(p, true) !== 0x02014b50) throw new Error('zip');
      const [name, extra, note] = [28, 30, 32].map((x) => d.getUint16(p + x, true));
      const e: Entry = { method: d.getUint16(p + 10, true), crc: d.getUint32(p + 16, true), packed: d.getUint32(p + 20, true), size: d.getUint32(p + 24, true), at: d.getUint32(p + 42, true) };
      for (let x = p + 46 + name; x + 4 <= p + 46 + name + extra; x += 4 + d.getUint16(x + 2, true)) {
        if (d.getUint16(x, true) !== 1) continue;
        let y = x + 4;
        for (const f of ['size', 'packed', 'at'] as const)
          if (e[f] === BIG) {
            e[f] = Number(d.getBigUint64(y, true));
            y += 8;
          }
      }
      entries.set(new TextDecoder().decode(new Uint8Array(d.buffer, d.byteOffset + p + 46, name)), e);
      p += 46 + name + extra + note;
    }
    return new ZipReader(file, entries);
  }

  names = () => [...this.entries.keys()];

  /** What an entry has. Undefined when it is not there; it fails when it has been damaged. */
  async read(name: string, most = MOST): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const e = this.entries.get(name);
    if (!e) return;
    const h = new DataView(await this.file.slice(e.at, e.at + 30).arrayBuffer());
    if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50 || Math.max(e.size, e.packed) > most) throw new Error('zip');
    const from = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    let b = new Uint8Array(await this.file.slice(from, from + e.packed).arrayBuffer());
    if (e.method === 8) b = await through(b, new DecompressionStream('deflate-raw'), e.size);
    else if (e.method) throw new Error('zip');
    if (b.length !== e.size || crc32(b) !== e.crc) throw new Error('zip');
    return b;
  }
}
