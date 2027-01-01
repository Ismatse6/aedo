import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { deleteDoc, getTexts, putDoc, putTexts } from '../src/lib/db';
import { segmentBlocks } from '../src/lib/segment';
import { faceOf, into, isTurned, merge, seat, shownIn, stamp, turned, wanted } from '../src/lib/tongue';
import type { DocContent, DocMeta, Place, Stretch } from '../src/lib/types';

const one = 'Llegó el invierno a la aldea sin avisar a nadie. Nadie había guardado leña para el fuego. Los lobos bajaron del monte aquella misma noche.';
const eno = 'Winter came to the village without any warning. Nobody at all had put any firewood away. The wolves came down from the hills that very night.';
const content = {
  id: 'd',
  chapters: [{ title: 'Uno', blocks: [{ type: 'h1', text: 'Uno' }, { type: 'p', text: one }, { type: 'code', text: 'x = 1' }, { type: 'p', text: '* * *' }, { type: 'p', text: 'Fin de la historia.' }] }],
} as unknown as DocContent;
const doc = { id: 'd', title: 'La aldea', lang: 'es', chars: 1, chapterOffsets: [0], position: { chapter: 0, segment: 0 } } as unknown as DocMeta;
const texts = [{ key: 'd:en:0', doc: 'd', to: 'en', chapter: 0, blocks: { [-1]: 'One', 0: 'One', 1: eno } }];
const en = turned(doc, 'en');
const sentence = (text: string, p: { from: number }, lang: string) => segmentBlocks([{ type: 'p', text }], lang).filter((s) => s.from <= p.from).at(-1)!.text;

test('la traducción es el mismo libro, párrafo a párrafo', () => {
  const c = merge(content, texts);
  expect(c.chapters[0].title).toBe('One');
  expect(c.chapters[0].blocks.map((b) => b.text)).toEqual(['One', eno, 'x = 1', '* * *', 'Fin de la historia.']);
  // Programs and ornaments need no translation. What has not arrived says so.
  expect(c.chapters[0].blocks.map((b) => !!b.raw)).toEqual([false, false, false, false, true]);
  expect(content.chapters[0].blocks[1].text).toBe(one);
});

test('un sitio del original es la misma frase de la traducción, y vuelve', () => {
  const c = merge(content, texts);
  for (const s of segmentBlocks([{ type: 'p', text: one }], 'es')) {
    const there = into<Place>({ chapter: 0, block: 1, from: s.from }, c, en);
    const back = into(there, content, doc);
    expect(sentence(one, back, 'es')).toBe(s.text);
    expect(back.lang).toBeUndefined();
  }
  expect(sentence(eno, into({ chapter: 0, block: 1, from: one.indexOf('Los lobos') }, c, en), 'en')).toContain('wolves');
});

test('una nota abarca las mismas frases en los dos textos', () => {
  const c = merge(content, texts);
  const from = one.indexOf('Nadie había');
  const note: Stretch = { chapter: 0, block: 1, from, last: 1, to: one.indexOf(' Los lobos') };
  const there = into(note, c, en);
  expect(eno.slice(there.from, there.to)).toBe('Nobody at all had put any firewood away.');
  const back = into(there, content, doc);
  expect(one.slice(back.from, back.to)).toBe('Nadie había guardado leña para el fuego.');
  expect(back).not.toHaveProperty('partTo');
});

test('un sitio apuntado antes de que llegara la traducción sigue valiendo después', () => {
  const before = merge(content, []);
  const p = stamp<Place>({ chapter: 0, block: 1, from: one.indexOf('Los lobos') }, before, en);
  expect(p.lang).toBe('en');
  expect(sentence(eno, into(p, merge(content, texts), en), 'en')).toContain('wolves');
});

test('la ficha es la del idioma que se ve, y la original no cambia', () => {
  const c = merge(content, texts);
  const voice = { source: 's', id: 'v', name: 'V', lang: 'en' } as DocMeta['voice'];
  const face = faceOf({ ...en, voice: { ...voice!, id: 'otra' }, tongue: { to: 'en', on: true, voice } }, c);
  expect(face.lang).toBe('en');
  expect(face.voice).toBe(voice);
  expect(face.chars).toBe(c.chapters[0].blocks.reduce((n, b) => n + b.text.length, 0));
  const own = turned(en);
  expect([isTurned(own), shownIn(own), own.tongue?.to]).toEqual([false, undefined, 'en']);
  expect(faceOf(doc, content)).toBe(doc);
});

test('ofrece el idioma de quien lee, o el inglés si ya está en él', () => {
  expect([wanted({ lang: 'en' } as DocMeta, 'es'), wanted({ lang: 'es' } as DocMeta, 'es'), wanted({ lang: 'en' } as DocMeta, 'en')]).toEqual(['es', 'en', 'es']);
});

test('cada idioma se guarda aparte, se completa por partes y se borra con el libro', async () => {
  await putDoc(doc);
  await putTexts('d', 'en', [[0, 0, 'One'], [1, -1, 'Two']]);
  await putTexts('d', 'en', [[0, 1, 'Winter']]);
  await putTexts('d', 'fr', [[0, 0, 'Un']]);
  await putDoc({ ...doc, id: 'otro' });
  await putTexts('otro', 'en', [[0, 0, 'Other']]);
  expect((await getTexts('d', 'en')).map((x) => x.blocks)).toEqual([{ 0: 'One', 1: 'Winter' }, { [-1]: 'Two' }]);
  await deleteDoc('d');
  expect([(await getTexts('d', 'en')).length, (await getTexts('d', 'fr')).length, (await getTexts('otro', 'en')).length]).toEqual([0, 0, 1]);
  // What was on its way does not bring back a deleted book.
  expect(await putTexts('d', 'en', [[0, 0, 'One']])).toBe(false);
  expect(await getTexts('d', 'en')).toEqual([]);
});

test('una nota sobre un párrafo sin traducir se ajusta cuando llega, también por el final', () => {
  const before = merge(content, []);
  const p = stamp<Stretch>({ chapter: 0, block: 1, from: 0, last: 1, to: one.length }, before, en);
  const there = into(p, merge(content, texts), en);
  expect(eno.slice(there.from, there.to)).toBe(eno);
});

test('la lectura vuelve a su frase aunque hayan llegado párrafos de delante', () => {
  const two = { ...content, chapters: [{ title: '', blocks: [{ type: 'p', text: one }, { type: 'p', text: one }] }] } as unknown as DocContent;
  const before = merge(two, []);
  const spot = stamp<Place>({ chapter: 0, block: 1, from: one.indexOf('Los lobos') }, before, en);
  const after = merge(two, [{ ...texts[0], blocks: { 0: 'A single short sentence instead of three.' } }]);
  const at = seat({ ...en, position: { chapter: 0, segment: 5 }, spot }, after);
  expect(segmentBlocks(after.chapters[0].blocks, 'en')[at.segment]).toMatchObject({ block: 1, text: 'Los lobos bajaron del monte aquella misma noche.' });
});
