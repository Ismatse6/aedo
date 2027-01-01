import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { crc32, ZipReader, ZipWriter } from '../src/lib/zip';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b?: Uint8Array) => b && new TextDecoder().decode(b);

async function some(at?: number) {
  const z = new ZipWriter(at);
  await z.add('uno.json', bytes('Canta, oh diosa. '.repeat(500)), true);
  await z.add('carpeta/año 😀.txt', bytes('hola'));
  await z.add('vacío', new Uint8Array(0), true);
  return z.end();
}

test('lo que entra en el archivo sale igual, y lo de texto ocupa menos', async () => {
  const b = await some();
  expect(b.size).toBeLessThan(2000);
  const r = await ZipReader.open(b);
  expect(r.names()).toEqual(['uno.json', 'carpeta/año 😀.txt', 'vacío']);
  expect(text(await r.read('uno.json'))).toBe('Canta, oh diosa. '.repeat(500));
  expect(text(await r.read('carpeta/año 😀.txt'))).toBe('hola');
  expect(await r.read('vacío')).toHaveLength(0);
  expect(await r.read('otro')).toBeUndefined();
});

test('otros programas también lo abren', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aedo-'));
  try {
    writeFileSync(join(dir, 'a.zip'), new Uint8Array(await (await some()).arrayBuffer()));
    const out = execFileSync('python3', ['-I', '-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(z.testzip(), *z.namelist(), sep="|")', join(dir, 'a.zip')], { encoding: 'utf8' });
    expect(out.trim()).toBe('None|uno.json|carpeta/año 😀.txt|vacío');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('más allá de cuatro gigas sigue sabiendo dónde está cada cosa', async () => {
  const at = 5e9;
  const b = await some(at);
  // As if those five gigabytes were there.
  const long = { size: at + b.size, slice: (from: number, to: number) => b.slice(Math.max(0, from - at), Math.max(0, to - at)) } as Blob;
  const r = await ZipReader.open(long);
  expect(text(await r.read('carpeta/año 😀.txt'))).toBe('hola');
});

test('un archivo dañado o que no es uno se reconoce', async () => {
  const b = new Uint8Array(await (await some()).arrayBuffer());
  await expect(ZipReader.open(new Blob([bytes('no soy un zip')]))).rejects.toThrow();
  await expect(ZipReader.open(new Blob([b.slice(0, b.length - 40)]))).rejects.toThrow();
  const at = b.findIndex((_, i) => text(b.slice(i, i + 4)) === 'hola');
  b[at] ^= 1;
  await expect((await ZipReader.open(new Blob([b]))).read('carpeta/año 😀.txt')).rejects.toThrow();
  expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
});
