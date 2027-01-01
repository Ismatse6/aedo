import { expect, test } from 'vitest';
import { blend, factsOf, flat, later, packed, placeIn, printOf, spare } from '../src/lib/sync';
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
  const mine = [note({ id: 'a', text: 'mía', at: 1, edited: 50, base: 40 }), note({ id: 'b', at: 1 }), note({ id: 'c', text: 'de antes', at: 1 })];
  // The first one was changed on both without knowing of each other.
  const r = { notes: [note({ id: 'a', text: 'suya', edited: 60, base: 40 }), note({ id: 'c', text: 'corregida', edited: 60 }), note({ id: 'd', at: 5 }), note({ id: 'e', at: 5 })], gone: { b: 30 } };
  const { put, drop } = blend('a', mine, r, { d: 7 }, false);
  expect(drop.map((n) => n.id)).toEqual(['b']);
  expect(put.map((n) => n.text)).toEqual(['suya', 'mía', 'corregida', 'x']);
  expect(put.at(-1)!.id).toBe('e');
  expect(put[1]).toEqual(spare(mine[0]));
  // What the server already had, it sets aside itself.
  expect(blend('a', mine, r, { d: 7 }, true).put.map((n) => n.text)).toEqual(['suya', 'corregida', 'x']);
  // And there is nothing to set aside when who wrote it knew mine.
  expect(blend('a', mine, { notes: [note({ id: 'a', text: 'suya', edited: 60, base: 50 })] }, {}, false).put.map((n) => n.text)).toEqual(['suya']);
});

test('el texto que se aparta se llama igual que en el servidor', () => {
  // sha256("n1:1700000000000"), as `sync.py` does it.
  expect(spare(note({ id: 'n1', at: 5, edited: 1700000000000, open: true, base: 3 }))).toEqual(note({ id: '8c4593685b76855715185148c76c27a1', at: 5, edited: 1700000000000 }));
});

test('una nota borrada aquí y corregida allí vuelve, pero solo para mí', () => {
  const r = { notes: [note({ at: 1, shown: 5, edited: 60, open: true })] };
  expect(blend('a', [], r, { n: 30 }, true).put).toMatchObject([{ open: undefined, shown: 30 }]);
  expect(blend('a', [], { notes: [{ ...r.notes[0], shown: 31 }] }, { n: 30 }, true).put).toMatchObject([{ open: true, shown: 31 }]);
});

test('dos copias del mismo texto son un solo libro', () => {
  const [a, b] = [doc({ parts: [3, 4], marks: [{ id: 'm', chapter: 1, block: 0, from: 0, at: 1 }], gone: { x: 4 } }), doc({ id: 'b', parts: [7], gone: { x: 9 } })];
  const mine = [note({ place: { chapter: 1, block: 1, from: 0, last: 1, to: 2 } }), note({ id: 'o', doc: 'b', place: { chapter: 0, block: 4, from: 0, last: 4, to: 2 } })];
  const x = packed([a, b], mine);
  expect(x.marks![0].block).toBe(3);
  expect(x.notes!.map((n) => n.place!.block)).toEqual([4, 4]);
  expect(x.gone).toEqual({ x: 9 });
  // Each note stays in the copy where it is.
  expect(blend('a', mine, { notes: [note({ id: 'o', text: 'y', edited: 9 }), note({ id: 'p' })] }, {}, true).put.map((n) => n.doc)).toEqual(['b', 'a']);
});

test('una nota borrada y recuperada en otro dispositivo se queda', () => {
  const { put, drop } = blend('a', [note({ at: 1 })], { notes: [note({ text: 'otra vez', edited: 60 })], gone: { n: 30 } }, {}, true);
  expect(put.map((n) => n.text)).toEqual(['otra vez']);
  expect(drop).toEqual([]);
});

test('corregir una nota no la vuelve a abrir a los demás, ni cerrarla deshace la corrección', () => {
  const closed = note({ at: 1, shown: 30 });
  const fixed = note({ at: 1, open: true, shown: 20, text: 'corregida', edited: 40 });
  expect(blend('a', [closed], { notes: [fixed] }, {}, true).put).toMatchObject([{ text: 'corregida', open: undefined, shown: 30 }]);
  expect(blend('a', [fixed], { notes: [closed] }, {}, true).put).toMatchObject([{ text: 'corregida', edited: 40, open: undefined, shown: 30 }]);
  expect(blend('a', [closed], { notes: [closed] }, {}, true).put).toEqual([]);
});

test('un sitio del texto es el mismo aunque los capítulos se hayan partido de otra manera', () => {
  const p = { chapter: 2, block: 1, from: 7, last: 2, to: 3 };
  const wire = flat(p, [3, 0, 4]);
  expect(wire).toEqual({ chapter: 0, block: 4, from: 7, last: 5, to: 3 });
  expect(placeIn(wire, [3, 0, 4])).toEqual(p);
  expect(placeIn(wire, [7])).toEqual(wire);
  // What went from one chapter into another stays in the first one.
  expect(placeIn(wire, [5, 2])).toEqual({ ...wire, last: 4 });
  expect(placeIn({ chapter: 0, block: 7, from: 0 }, [3, 4])).toBeUndefined();
});

test('solo se manda lo que ha cambiado', () => {
  const d = doc({ stop: { chapter: 0, block: 1, from: 0, at: 5 }, marks: [{ id: 'm', chapter: 0, block: 0, from: 0, at: 1 }] });
  const has = factsOf([d], []);
  expect(Object.keys(packed([d], []))).toEqual(['stop', 'marks']);
  expect(packed([d], [], has)).toEqual({});
  expect(Object.keys(packed([{ ...d, stop: { ...d.stop!, at: 6 } }], [], has))).toEqual(['stop']);
  expect(packed([{ ...d, marks: [], gone: { m: 9 } }], [note({})], has)).toEqual({ notes: [{ id: 'n', text: 'x', at: 1 }], gone: { m: 9 }, wiped: {} });
});

test('de dos copias vale el último punto, aunque después se haya abierto la otra', () => {
  const [a, b] = [doc({ id: 'b', parts: [9], stop: { chapter: 0, block: 1, from: 0, at: 5 } }), doc({ parts: [9], progress: 0.9, stop: { chapter: 0, block: 8, from: 0, at: 50 } })];
  expect(packed([a, b], []).stop).toMatchObject({ block: 8, at: 50, progress: 0.9 });
});

test('borrar una nota en otro dispositivo no se lleva lo que se estaba escribiendo aquí', () => {
  const mine = [note({ at: 1, edited: 20, base: 1, text: 'a medias' })];
  const { put, drop } = blend('a', mine, { gone: { n: 30 } }, {}, false);
  expect([put, drop]).toEqual([[spare(mine[0])], mine]);
  // The server, if it knew it, has already set it aside.
  expect(blend('a', mine, { gone: { n: 30 } }, {}, true).put).toEqual([]);
});

test('abrir una nota no enseña un texto posterior que se escribió solo para uno', () => {
  const [opened, mine] = [note({ open: true, shown: 90 }), note({ text: 'en privado', edited: 50 })];
  for (const [a, b] of [[opened, mine], [mine, opened]]) expect(blend('a', [a], { notes: [b] }, {}, true).put).toMatchObject([{ text: 'en privado', open: undefined, shown: 90 }]);
  // The same text, or one corrected with the note already open.
  expect(blend('a', [note({})], { notes: [opened] }, {}, true).put).toMatchObject([{ open: true }]);
  expect(blend('a', [opened], { notes: [note({ text: 'otra', edited: 95, open: true, shown: 90 })] }, {}, true).put).toMatchObject([{ text: 'otra', open: true }]);
});
