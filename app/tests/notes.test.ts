import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { inOrder, quoteOf, settle } from '../src/lib/notes';
import { segmentAt, segmentBlocks } from '../src/lib/segment';
import type { DocContent, Note } from '../src/lib/types';
import { wordOf } from '../src/lib/word';

const c: DocContent = {
  id: 'a',
  chapters: [
    { title: 'Uno', blocks: [{ type: 'p', text: 'La mar estaba en calma.' }, { type: 'p', text: 'Nadie dijo nada.' }] },
    { title: 'Dos', blocks: [{ type: 'p', text: 'Amaneció. La mar estaba en calma otra vez.' }] },
  ],
};
const note = (o: Partial<Note>): Note => ({ id: 'n', doc: 'a', text: 'x', at: 1, ...o });

test('una nota puede ir de un párrafo a otro', () => {
  expect(quoteOf(c, { chapter: 0, block: 0, from: 14, last: 1, to: 5 })).toBe('en calma.\nNadie');
});

test('en otra copia del libro, la nota busca sus palabras', () => {
  const place = { chapter: 5, block: 0, from: 0, last: 0, to: 9 };
  expect(settle(note({ place, quote: 'Amaneció.' }), c).place).toEqual({ chapter: 1, block: 0, from: 0, last: 0, to: 9 });
  const here = note({ place: { chapter: 0, block: 1, from: 0, last: 1, to: 5 }, quote: 'Nadie' });
  expect(settle(here, c)).toBe(here);
  // It is still worth reading without its place.
  expect(settle(note({ place, quote: 'No está' }), c).place).toBeUndefined();
});

test('primero las del libro, y después según van en el texto', () => {
  const at = (chapter: number, block: number, from: number, id: string) => note({ id, place: { chapter, block, from, last: block, to: from + 1 } });
  expect(inOrder([at(1, 0, 0, 'd'), at(0, 1, 4, 'c'), at(0, 0, 9, 'b'), note({ id: 'a' })]).map((n) => n.id)).toEqual(['a', 'b', 'c', 'd']);
});

test('el sitio es el mismo aunque las frases se dividan de otra manera', () => {
  const blocks = [{ type: 'p' as const, text: 'Uno de los marineros de aquella nave tenía miedo del agua. Otro de ellos cantaba para que se le pasara.' }, { type: 'p' as const, text: 'Llegaron.' }];
  const segs = segmentBlocks(blocks, 'es');
  expect(segs.length).toBe(3);
  expect(segmentAt(segs, { block: 0, from: 0 })).toBe(0);
  expect(segmentAt(segs, { block: 0, from: segs[0].to - 1 })).toBe(0);
  expect(segmentAt(segs, { block: 0, from: segs[1].from })).toBe(1);
  expect(segmentAt(segs, { block: 1, from: 0 })).toBe(2);
  expect(segmentAt(segs, { block: 9, from: 0 })).toBe(2);
});

test('el documento de Word es XML correcto aunque el texto traiga cosas raras', async () => {
  const blob = await wordOf({ title: 'A & <B>', author: 'Homero', lang: 'es' }, [{ n: note({ text: 'uno\u0007 \ud83d dos 😀\ntres\n\ncuatro' }) }, { n: note({ quote: '<i>', place: { chapter: 0, block: 0, from: 0, last: 0, to: 3 } }), page: 3, chapter: 'Uno' }]);
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const xml = await zip.file('word/document.xml')!.async('string');
  for (const f of ['word/document.xml', 'word/styles.xml', '[Content_Types].xml']) execFileSync('python3', ['-I', '-c', 'import sys,xml.dom.minidom as m;m.parseString(sys.stdin.buffer.read())'], { input: await zip.file(f)!.async('string') });
  expect(xml).toContain('uno  dos 😀');
  expect(xml).toContain('&lt;i&gt; (');
  expect(xml).toContain('A &amp; &lt;B&gt;');
});
