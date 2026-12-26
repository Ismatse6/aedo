import { expect, test } from 'vitest';
import { chapterParts, join, stretch } from '../src/lib/offline';
import { CPS } from '../src/lib/player';
import type { DocContent, DocMeta } from '../src/lib/types';

const sentence = 'Era una noche tranquila y el viento soplaba entre los árboles de aquella casa vieja.';
const chapters = [0, 1, 2].map((i) => ({ title: `C${i}`, blocks: Array.from({ length: 10 }, () => ({ type: 'p' as const, text: sentence })) }));
const each = sentence.length * 10;
const content: DocContent = { id: 'a', chapters };
const doc = (chapter: number, segment: number, progress: number) =>
  ({ id: 'a', lang: 'es', chars: each * 3, chapterOffsets: [0, each, each * 2], position: { chapter, segment }, progress }) as DocMeta;

test('unas horas son desde donde se va leyendo', () => {
  const { parts, last } = stretch(doc(0, 4, 4 / 30), content, (each * 1) / CPS);
  expect(last).toBe(1);
  expect(parts[0]).toEqual([4, Infinity]);
  expect(parts[1][0]).toBe(0);
  expect(parts[1][1]).toBeGreaterThanOrEqual(4);
  expect(parts[1][1]).toBeLessThanOrEqual(6);
  expect(parts[2]).toBeUndefined();
});

test('más horas de las que quedan son hasta el final', () => {
  expect(stretch(doc(1, 2, 0.4), content, 1e6)).toEqual({ parts: { 1: [2, Infinity], 2: [0, Infinity] }, last: 2 });
});

test('un libro terminado vuelve a empezar', () => {
  expect(stretch({ ...doc(2, 9, 1), finishedAt: 1 }, content, 1e6).parts[0]).toEqual([0, Infinity]);
});

test('pedir más se suma a lo pedido', () => {
  expect(join({ 0: [4, Infinity], 1: [0, 5] }, chapterParts([1, 2]))).toEqual({ 0: [4, Infinity], 1: [0, Infinity], 2: [0, Infinity] });
});
