import { expect, test } from 'vitest';
import { lastPage, pageAt, pagesOf } from '../src/lib/pages';
import type { Block, DocContent, DocMeta, Segment } from '../src/lib/types';

const doc = (o: Partial<DocMeta>): DocMeta => ({ id: 'a', title: 'x', kind: 'epub', lang: 'es', addedAt: 0, chars: 17000, chapterOffsets: [0], position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: false, ...o });
const seg = (block: number, from: number): Segment => ({ index: 0, block, from, to: from + 5, text: '' });
const line = (page: number, from: number, to: number) => ({ page, x: 0, y: 0, w: 1, h: 1, from, to });
const book = (...blocks: Block[][]): DocContent => ({ id: 'a', chapters: blocks.map((b) => ({ title: '', blocks: b })) });

test('un PDF tiene las suyas, también cuando un párrafo cruza de una a otra', () => {
  const c = book([{ type: 'h1', text: 'Título' }, { type: 'p', text: 'a'.repeat(100), lines: [line(3, 0, 50), line(4, 50, 100)] }, { type: 'p', text: 'sin líneas' }]);
  const d = doc({ kind: 'pdf', pages: 9 });
  expect(pageAt(d, c, 0, seg(1, 10))).toBe(3);
  expect(pageAt(d, c, 0, seg(1, 50))).toBe(4);
  expect(pageAt(d, c, 0, seg(2, 0))).toBe(4);
  expect(pagesOf(d)).toBe(9);
  // One added before they were counted.
  expect(pagesOf(doc({ kind: 'pdf' }))).toBeUndefined();
  expect(pagesOf(doc({ kind: 'pdf' }), c)).toBe(4);
});

test('en un libro electrónico salen de lo que ocupa el texto', () => {
  const c = book([{ type: 'p', text: 'a'.repeat(8500) }], [{ type: 'p', text: 'a'.repeat(8500) }]);
  const d = doc({ chapterOffsets: [0, 8500] });
  expect(pagesOf(d)).toBe(10);
  expect(pageAt(d, c, 0, seg(0, 0))).toBe(1);
  expect(pageAt(d, c, 1, seg(0, 0))).toBe(6);
  expect(pageAt(d, c, 1, seg(0, 8499))).toBe(10);
  expect(pagesOf(doc({ chars: 900 }))).toBeUndefined();
});

test('la ficha dice la última página leída', () => {
  expect(lastPage(doc({ progress: 0.5, page: 7 }))).toBe(7);
  expect(lastPage(doc({ progress: 0.5 }))).toBe(6);
  expect(lastPage(doc({ progress: 1, page: 7, finishedAt: 1 }))).toBe(10);
});
