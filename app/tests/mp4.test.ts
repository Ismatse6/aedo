import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { closing, opening } from '../src/lib/mp4';

const has = (() => {
  try {
    return !!execFileSync('ffprobe', ['-version']);
  } catch {
    return false;
  }
})();

// The sound is not written: the file has a hole where it would go, and takes nothing on the disk.
test.skipIf(!has)('un audiolibro de más de cuatro gigas y de treinta horas sigue entero', () => {
  const [rate, frame, size] = [48000, 1024, 900];
  const n = Math.ceil((30 * 3600 * rate) / frame);
  const marks = Array.from({ length: 300 }, (_, i) => ({ title: `Capítulo ${i + 1}`, start: i * 360, end: (i + 1) * 360 }));
  const sizes = new Uint32Array(n).fill(size);
  const { inside, after } = closing({ title: 'Largo', note: '', marks, rate, config: new Uint8Array([0x11, 0x88]), sizes, frame, delay: 1024 });
  const dir = mkdtempSync(join(tmpdir(), 'aedo-'));
  try {
    const path = join(dir, 'x.m4b');
    const f = openSync(path, 'w');
    const head = opening(n * size + inside.length);
    writeSync(f, head, 0, head.length, 0);
    writeSync(f, inside, 0, inside.length, head.length + n * size);
    writeSync(f, after, 0, after.length, head.length + n * size + inside.length);
    closeSync(f);
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_chapters', '-show_entries', 'stream=duration', '-of', 'json', path], { encoding: 'utf8' })) as { format: { duration: string }; chapters: { start_time: string; tags: { title: string } }[] };
    expect(Number(p.format.duration)).toBeCloseTo(30 * 3600, 0);
    expect(p.chapters).toHaveLength(300);
    expect([p.chapters[299].tags.title, Number(p.chapters[299].start_time)]).toEqual(['Capítulo 300', 299 * 360]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('un título larguísimo se corta entre dos letras', () => {
  const title = `${'я'.repeat(126)}😀${'я'.repeat(600)}`;
  const { inside, after } = closing({ title: 'x', note: '', marks: [{ title, start: 0, end: 1 }], rate: 24000, config: new Uint8Array([0x11, 0x88]), sizes: [9], frame: 1024, delay: 0 });
  const strict = new TextDecoder('utf-8', { fatal: true });
  const long = new DataView(inside.buffer, inside.byteOffset).getUint16(0);
  expect(title.startsWith(strict.decode(inside.subarray(2, 2 + long)))).toBe(true);
  expect(long).toBe(1000);
  // In the other list there is only room for 255, and the face would not fit whole.
  const at = new TextDecoder('latin1').decode(after).indexOf('chpl') + 4 + 4 + 4 + 1 + 8;
  expect(after[at]).toBe(252);
  expect(strict.decode(after.subarray(at + 1, at + 253))).toBe('я'.repeat(126));
});
