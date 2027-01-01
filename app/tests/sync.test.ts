import { expect, test } from 'vitest';
import { blend, factsOf, later, packed, printOf } from '../src/lib/sync';
import type { DocMeta, Note } from '../src/lib/types';

const note = (o: Partial<Note>): Note => ({ id: 'n', doc: 'a', text: 'x', at: 1, ...o });
const doc = (o: Partial<DocMeta>) => ({ id: 'a', progress: 0.5, ...o }) as DocMeta;

test('la huella de un texto es la que le da el servidor', () => {
  // sha256("Canta, oh diosa\n😀"), as `shelf.py` does it.
  const c = { id: 'a', chapters: [{ title: 'Uno', blocks: [{ type: 'p' as const, text: 'Canta, oh diosa' }] }, { title: '', blocks: [{ type: 'p' as const, text: '😀' }] }] };
  expect(printOf(c)).toBe('630465d60bdeeaa3c80aecaf9149605f');
});

test('gana la última posición, y de las antiguas la que va más adelante', () => {
  expect(later({ at: 2, progress: 0.1 }, { at: 1, progress: 0.9 })).toBe(true);
  expect(later({ at: 1, progress: 0.9 }, { at: 1, progress: 0.9 })).toBe(false);
  expect(later({ at: 9, progress: 0.9, old: true }, { at: 1, progress: 0.1 })).toBe(false);
  expect(later({ at: 1, progress: 0.9, old: true }, { at: 9, progress: 0.1, old: true })).toBe(true);
});

test('las notas se juntan, y lo que alguien ha escrito no se pierde', () => {
  const mine = [note({ id: 'a', text: 'mía', at: 1, edited: 50 }), note({ id: 'b', at: 1 }), note({ id: 'c', text: 'de antes', at: 1 })];
  // Both were changed without knowing of each other after 40.
  const { put, drop } = blend('a', mine, { notes: [note({ id: 'a', text: 'suya', edited: 60 }), note({ id: 'c', text: 'corregida', edited: 60 }), note({ id: 'd', at: 5 }), note({ id: 'e', at: 5 })], gone: { b: 30 } }, { d: 7 }, 40);
  expect(drop.map((n) => n.id)).toEqual(['b']);
  expect(put.map((n) => n.text)).toEqual(['suya', 'mía', 'corregida', 'x']);
  expect(put.at(-1)!.id).toBe('e');
  expect(put[1].id).not.toBe('a');
});

test('una nota borrada y recuperada en otro dispositivo se queda', () => {
  const { put, drop } = blend('a', [note({ at: 1 })], { notes: [note({ text: 'otra vez', edited: 60 })], gone: { n: 30 } }, {}, 40);
  expect(put.map((n) => n.text)).toEqual(['otra vez']);
  expect(drop).toEqual([]);
});

test('solo se manda lo que ha cambiado', () => {
  const d = doc({ stop: { chapter: 0, block: 1, from: 0, at: 5 }, marks: [{ id: 'm', chapter: 0, block: 0, from: 0, at: 1 }] });
  const has = factsOf(d, []);
  expect(Object.keys(packed(d, []))).toEqual(['stop', 'marks']);
  expect(packed(d, [], has)).toEqual({});
  expect(Object.keys(packed({ ...d, stop: { ...d.stop!, at: 6 } }, [], has))).toEqual(['stop']);
  expect(packed({ ...d, marks: [], gone: { m: 9 } }, [note({})], has)).toEqual({ notes: [{ id: 'n', text: 'x', at: 1 }], gone: { m: 9 } });
});
