import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { castKey, change, countLines, dress, fill, give, MAN, NARRATOR, renumber, speakerOf, undress, voiceBy, WOMAN } from '../src/lib/cast';
import { blocksOf, partsOf } from '../src/lib/casting';
import { deleteDoc, getCast, putDoc } from '../src/lib/db';
import { pieces } from '../src/lib/dialogue';
import { rest, segmentBlocks, spoken } from '../src/lib/segment';
import type { Cast, Character, DocContent, DocMeta, Voice, VoiceRef } from '../src/lib/types';

/** What each one says: 0, 1… for the turns and N for the narrator. */
const cut = (text: string) => pieces(text).map((p) => `${p.turn ?? 'N'}:${text.slice(p.from, p.to).trim()}`);

test.each<[string, string[]]>([
  ['Llovía sobre la ciudad.', ['N:Llovía sobre la ciudad.']],
  ['—No vendrá.', ['0:—No vendrá.']],
  ['—No vendrá —dijo ella.', ['0:—No vendrá', 'N:—dijo ella.']],
  ['—No vendrá —dijo ella—. Lo sé.', ['0:—No vendrá', 'N:—dijo ella—.', '0:Lo sé.']],
  ['—¿Y tú? —preguntó Juan, y miró al mar—. ¿Qué harás?', ['0:—¿Y tú?', 'N:—preguntó Juan, y miró al mar—.', '0:¿Qué harás?']],
  ['—Ven. —Se levantó de la silla—. Mira esto.', ['0:—Ven.', 'N:—Se levantó de la silla—.', '0:Mira esto.']],
  ['La casa —una ruina— seguía en pie.', ['N:La casa —una ruina— seguía en pie.']],
  ['«Qué tarde es», pensó Ana.', ['0:«Qué tarde es»', 'N:, pensó Ana.']],
  ['Leía «El Quijote» todas las noches.', ['N:Leía «El Quijote» todas las noches.']],
  ['—¿Vienes? —preguntó Ana. —No —respondió Luis.', ['0:—¿Vienes?', 'N:—preguntó Ana.', '1:—No', 'N:—respondió Luis.']],
  ['—¿Vienes? —preguntó Ana —. Di algo.', ['0:—¿Vienes?', 'N:—preguntó Ana —.', '0:Di algo.']],
  ['«Ven aquí», dijo Ana. «No quiero», respondió Luis.', ['0:«Ven aquí»', 'N:, dijo Ana.', '1:«No quiero»', 'N:, respondió Luis.']],
  ['«Ven aquí», dijo Ana, «que es tarde».', ['0:«Ven aquí»', 'N:, dijo Ana,', '0:«que es tarde»', 'N:.']],
  ['«Sí», respondió Ana.', ['0:«Sí»', 'N:, respondió Ana.']],
  ['«Vamos —responde Ana—. Es tarde».', ['0:«Vamos', 'N:—responde Ana—.', '0:Es tarde»', 'N:.']],
  ['«Mi hermana —Marta— no vendrá».', ['0:«Mi hermana —Marta— no vendrá»', 'N:.']],
  ['El «Sí» de Ana, que se decía a sí misma valiente, no se oyó.', ['N:El «Sí» de Ana, que se decía a sí misma valiente, no se oyó.']],
  ['Ana dijo: «Te quiero».', ['N:Ana dijo:', '0:«Te quiero»', 'N:.']],
  ['Ana dijo: «Ven».', ['N:Ana dijo:', '0:«Ven»', 'N:.']],
  ['«Me voy —dijo Ana—. No volveré».', ['0:«Me voy', 'N:—dijo Ana—.', '0:No volveré»', 'N:.']],
  ['«Mi casa —la de antes— ya no existe».', ['0:«Mi casa —la de antes— ya no existe»', 'N:.']],
  ['–Hola –dijo.', ['0:–Hola', 'N:–dijo.']],
])('separa lo que se dice de lo que se cuenta: %s', (text, want) => {
  expect(cut(text)).toEqual(want);
});

test('ningún trozo se deja nada ni se pisa con otro', () => {
  for (const text of ['—¿Vienes?—No.—Pues adiós.', '—a—b—c—', '«»', '—', '— — —', '"Hola" y "adiós", dijo.', '«Sin cerrar', '—Vale…— ', '-Sí -dijo-. No.']) {
    const p = pieces(text);
    expect(p[0].from).toBe(0);
    expect(p.at(-1)!.to).toBe(text.length);
    p.slice(1).forEach((x, i) => expect(x.from).toBe(p[i].to));
  }
});

const content = {
  id: 'n',
  chapters: [
    { title: 'Uno', blocks: [{ type: 'h1', text: 'Uno' }, { type: 'p', text: 'Ana llegó tarde. Luis la esperaba.' }, { type: 'p', text: '—Llegas tarde —dijo Luis—. Son las ocho y media de la noche.' }, { type: 'p', text: '—Lo sé.' }] },
    { title: 'Dos', blocks: [{ type: 'p', text: 'Al día siguiente no se dijeron nada.' }] },
  ],
} as unknown as DocContent;
const someone = (id: number, name: string, gender: 'f' | 'm', age = 2, others: string[] = []): Character => ({ id, name, gender, age, others, about: '' });
const cast = (o: Partial<Cast> = {}): Cast => ({ key: 'n:', doc: 'n', at: 1, people: [someone(0, 'Luis', 'm'), someone(1, 'Ana', 'f', 1)], narrator: null, who: { 0: { 2: [[0, 1]], 3: [[1, 0]] } }, fixed: {}, voices: {}, on: true, ...o });
const O = { skipCitations: true, skipUrls: true, skipParens: false };

test('cada frase es de una sola voz, y se lee sin las rayas', () => {
  const c = dress(content, cast());
  const segs = segmentBlocks(c.chapters[0].blocks);
  const talk = segs.filter((s) => s.said);
  expect(talk.map((s) => [s.said!.who ?? 'N', spoken(s, O)])).toEqual([[0, 'Llegas tarde'], ['N', 'dijo Luis.'], [0, 'Son las ocho y media de la noche.'], [1, 'Lo sé.']]);
  expect(talk.map((s) => s.said!.sure)).toEqual([true, undefined, true, false]);
  // Between one voice and another there is a breath.
  expect(rest(segs, talk[0].index, c.chapters[0].blocks)).toBe(0.12);
  expect(rest(segs, talk[1].index, c.chapters[0].blocks)).toBe(0.25);
  // What does not change is the same, so that it does not have to be painted again.
  expect(c.chapters[1]).toBe(content.chapters[1]);
  const later = dress(c, cast({ who: { 0: { 2: [[0, 1]], 3: [[1, 1]] } } }));
  expect(later.chapters[0].blocks[2]).toBe(c.chapters[0].blocks[2]);
  expect(later.chapters[0].blocks[3].talk![0].sure).toBe(true);
  expect(undress(later).chapters).toEqual(content.chapters);
});

test('hasta que se sabe quién habla, las frases son las mismas y las lee el narrador', () => {
  const none = dress(content, cast({ who: {} }));
  const all = dress(content, cast());
  const at = (c: DocContent) => segmentBlocks(c.chapters[0].blocks).map((s) => [s.block, s.from, s.to]);
  expect(at(none)).toEqual(at(all));
  expect(segmentBlocks(none.chapters[0].blocks).every((s) => speakerOf(cast(), s) === NARRATOR)).toBe(true);
});

test('lo que corrige la persona manda sobre lo que dice el servidor', () => {
  const c = cast({ fixed: { '0:3:0': 0 } });
  expect(dress(content, c).chapters[0].blocks[3].talk![0]).toMatchObject({ who: 0, sure: true });
  expect(countLines(c)).toEqual(new Map([[0, 2]]));
});

const v = (id: string, gender: 'f' | 'm', hz: number, ages: number[], engine = 'q'): Voice => ({ engine, id, name: id, lang: 'es', gender, of: id.split('~')[0], hz, ages });
const VOICES = [v('p', 'm', 122, [3, 2]), v('p~120', 'm', 151, [1]), v('a', 'm', 93, [2, 3]), v('t', 'm', 128, [2]), v('s', 'f', 188, [1, 2]), v('e', 'f', 154, [2, 3]), v('c', 'f', 170, [2, 1]), v('s~130', 'f', 240, [0]), v('otro', 'm', 100, [2], 'k')];
const main: VoiceRef = { source: 's', engine: 'q', id: 'a', name: 'a', lang: 'es' };

test('a cada uno una voz que le va, distinta de la del narrador y de las demás', () => {
  const people = [someone(0, 'Luis', 'm'), someone(1, 'Ana', 'f', 1), someone(2, 'Abuela', 'f', 3), someone(3, 'Pepito', 'm', 0), someone(4, 'Mozo', 'm', 1)];
  const c = fill(cast({ people }), main, VOICES);
  const by = Object.fromEntries(Object.entries(c.voices.q).map(([k, x]) => [k, x.id]));
  expect(by).toMatchObject({ 0: 't', 1: 's', 2: 'e', 3: 's~130', 4: 'p~120' });
  expect(Object.keys(by).map(Number).sort()).toEqual([MAN, WOMAN, 0, 1, 2, 3, 4].sort());
  // Nothing is touched when everyone has theirs, and the same is returned.
  expect(fill(c, main, VOICES)).toBe(c);
  // The narrator now has the voice of Luis: only his changes.
  const other = fill(c, { ...main, id: 't' }, VOICES);
  expect(other.voices.q[0].id).not.toBe('t');
  expect(other.voices.q[1]).toEqual(c.voices.q[1]);
  // One chosen by the person stays even then.
  expect(fill(give(c, 'q', 0, 't'), { ...main, id: 't' }, VOICES).voices.q[0]).toEqual({ id: 't', own: true });
  expect(fill(cast(), { ...main, source: 'device' }, VOICES).voices).toEqual({});
});

test('en primera persona, quien cuenta la historia tiene la voz del narrador si puede ser la suya', () => {
  const luis = fill(cast({ narrator: 0 }), main, VOICES);
  expect(luis.voices.q[0].id).toBe('a');
  expect(fill(luis, { ...main, id: 't' }, VOICES).voices.q[0].id).toBe('t');
  const ana = fill(cast({ narrator: 1 }), main, VOICES);
  const segs = segmentBlocks(dress(content, ana).chapters[0].blocks);
  // Ana tells it, with the voice of a woman although the narrator chosen is a man.
  expect(voiceBy(ana, segs[1], main).id).toBe(ana.voices.q[1].id);
  expect(['s', 'c']).toContain(ana.voices.q[1].id);
  expect(voiceBy(ana, segs[1], { ...main, source: 'device' })).toMatchObject({ source: 'device', id: 'a' });
});

test('al volver a analizar, cada uno conserva lo que decidió la persona', () => {
  const old = give(cast({ fixed: { '0:3:0': 0, '0:2:0': MAN } }), 'q', 1, 'c');
  const { fixed, voices } = renumber(fill(old, main, VOICES), [someone(0, 'Anita', 'f', 1, ['Ana']), someone(1, 'Luis', 'm')]);
  expect(fixed).toEqual({ '0:3:0': 1, '0:2:0': MAN });
  expect(voices).toEqual({ q: { 0: { id: 'c', own: true } } });
});

test('a quien no aparece esta vez no se le quita lo que decidió la persona', () => {
  const old = give(cast({ fixed: { '0:3:0': 1 } }), 'q', 1, 'c');
  const { people, fixed, voices } = renumber(old, [someone(0, 'Petra', 'f'), someone(1, 'Luis', 'm')]);
  expect(people.map((p) => [p.id, p.name])).toEqual([[0, 'Petra'], [1, 'Luis'], [2, 'Ana']]);
  expect(fixed).toEqual({ '0:3:0': 2 });
  expect(voices).toEqual({ q: { 2: { id: 'c', own: true } } });
  // Of whom nothing was decided, nothing is kept.
  expect(renumber(cast(), [someone(0, 'Petra', 'f')]).people).toHaveLength(1);
});

test('al servidor le llega separado lo que se dice de lo que se cuenta', () => {
  expect(blocksOf(content)).toEqual([
    [0, 0, [[null, 'Uno']]],
    [0, 1, [[null, 'Ana llegó tarde. Luis la esperaba.']]],
    [0, 2, [[0, '—Llegas tarde '], [null, '—dijo Luis—.'], [0, ' Son las ocho y media de la noche.']]],
    [0, 3, [[0, '—Lo sé.']]],
    [1, 0, [[null, 'Al día siguiente no se dijeron nada.']]],
  ]);
});

test('los cambios seguidos no se pisan, y se van con el documento', async () => {
  const key = castKey('n');
  expect(await change(key, () => cast())).toBeUndefined(); // the document is not here
  await putDoc({ id: 'n' } as DocMeta);
  await change(key, () => cast());
  await Promise.all([change(key, (c) => ({ ...c!, fixed: { ...c!.fixed, a: 1 } })), change(key, (c) => ({ ...c!, fixed: { ...c!.fixed, b: 2 } }))]);
  expect((await getCast(key))!.fixed).toEqual({ a: 1, b: 2 });
  await deleteDoc('n');
  expect(await getCast(key)).toBeUndefined();
});

test('se sabe cuánto trabajo da analizar una novela, y el que falta', () => {
  const talk = (n: number): [number | null, string][] => [[0, 'x'.repeat(n)]];
  const tell = (n: number): [number | null, string][] => [[null, 'n'.repeat(n)]];
  const blocks = blocksOf({ id: 'x', chapters: [] });
  blocks.push([0, 0, talk(100)], [0, 1, tell(200)], [0, 2, talk(100)], [0, 3, tell(1000)], [0, 4, tell(1000)], [0, 5, talk(50)], [1, 0, tell(12000)], [1, 1, talk(50)]);
  // Three stretches, the list and three scenes: a long silence and a chapter part them.
  expect(partsOf(blocks)).toBe(3 * 6 + 8 + 3);
  expect(partsOf(blocks, { people: [{}], who: { 0: { 0: [], 2: [] } } } as unknown as Cast)).toBe(2);
});
