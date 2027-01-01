import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { notices } from '../notices';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const lock = JSON.parse(read('../package-lock.json')) as { packages: Record<string, { version: string; dev?: boolean; optional?: boolean; license?: string }> };

test('cada proyecto que va dentro de la app tiene su aviso', () => {
  const all = notices();
  const inside = Object.entries(lock.packages).filter(([p, x]) => p && !x.dev && !x.optional).map(([p, x]) => `${p.split('node_modules/').pop()} ${x.version}`);
  expect(inside.length).toBeGreaterThan(30);
  expect(inside.filter((p) => !all.some((n) => `${n.name} ${n.version}` === p))).toEqual([]);
  for (const n of all) expect(n.text.length, n.name).toBeGreaterThan(200);
  expect(all.find((n) => n.name === 'pdfjs-dist')!.text).toMatch(/standard_fonts\/LICENSE_FOXIT[\s\S]*wasm\/LICENSE_OPENJPEG/);
  // If the encoder comes with another version, its notice has to say so.
  const aac = read('../node_modules/@mediabunny/aac-encoder/README.md');
  const ffmpeg = all.find((n) => n.name.startsWith('FFmpeg'))!;
  expect(ffmpeg.text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
  expect(ffmpeg.text).toContain(/FFmpeg\/commit\/(\w{40})/.exec(aac)![1]);
});

test('Aedo lleva la misma licencia en todas partes', () => {
  const text = read('../../LICENSE');
  expect(text).toContain('GNU AFFERO GENERAL PUBLIC LICENSE');
  expect(read('../../server/LICENSE')).toBe(text);
  expect(read('../../server/LICENSE-EXCEPTIONS.md')).toBe(read('../../LICENSE-EXCEPTIONS.md'));
  expect(notices()[0].text).toContain('additional permission under section 7');
  expect(read('../../server/pyproject.toml')).toContain('license = "AGPL-3.0-or-later"');
  expect(notices()[0]).toMatchObject({ name: 'Aedo', license: 'AGPL-3.0-or-later' });
});
