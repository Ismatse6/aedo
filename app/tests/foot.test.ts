// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { feetOf, onlyCites, otherVoice, saidOf, twice, voiceIn, withFeet } from '../src/lib/foot';
import { parseFile } from '../src/lib/parse';
import { blocksFromHtml } from '../src/lib/parse/html';
import { findNotes, headNotes } from '../src/lib/parse/notes';
import { layoutPages, type PageItems, type TextItem } from '../src/lib/parse/layout';
import { footStart, placeAt, printed, segmentAt, segmentBlocks } from '../src/lib/segment';
import { FOOT, into, merge, outside } from '../src/lib/tongue';
import type { Block, Chapter, DocContent, DocMeta, Feet, VoiceRef } from '../src/lib/types';

const feetIn = (chapters: Chapter[]) => chapters.flatMap((c) => c.blocks.flatMap((b) => (b.foot ?? []).map((f) => [b.text.slice(0, f.at).split(' ').pop(), f.text])));
const plain = (chapters: Chapter[]) => chapters.flatMap((c) => c.blocks.map((b) => b.text));

/** The pages of a book, already out of their file: that is tested in a real browser. */
async function epub(files: Record<string, string>, loose: Record<string, string> = {}): Promise<Chapter[]> {
  const body = (html: string) => new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html').body as Element;
  const pages = Object.entries(files).map(([f, html]) => ({ path: `${f}.xhtml`, body: body(html) }));
  const found = await findNotes(pages, (_, href) => href.split('#')[0], async (path) => (loose[path.slice(0, -6)] ? body(loose[path.slice(0, -6)]) : null));
  return headNotes(pages.map((p) => ({ title: '', blocks: blocksFromHtml(p.body, undefined, found) })));
}

describe('notas a pie de los libros electrónicos', () => {
  it('las que dicen lo que son, también en otro archivo', async () => {
    const c = await epub({
      a: '<h1>Uno</h1><p>El aedo<a epub:type="noteref" href="n.xhtml#n1">1</a> cantaba en palacio.</p>',
      n: '<h1>Notas</h1><aside epub:type="footnote" id="n1"><p>1. Cantor de la Grecia antigua. <a href="a.xhtml#r1">↩</a></p></aside>',
    });
    expect(feetIn(c)).toEqual([['aedo', 'Cantor de la Grecia antigua.']]);
    // Those of the end, and their heading, are not read again.
    expect(c.flatMap((x) => x.blocks.map((b) => !!b.apart))).toEqual([false, false, true, true]);
  });

  it('las que solo tienen un número y un enlace de ida y otro de vuelta', async () => {
    const c = await epub({
      a: '<p>Volvió a Ítaca <a id="r1" href="#f1">[1]</a> y luego a Troya.<a id="r2" href="#f2"><sup>2</sup></a></p><p class="footnote"><a id="f1" href="#r1">[1]</a> Isla del mar Jónico.</p><p class="footnote"><a id="f2" href="#r2">[2]</a> Ciudad de Asia.</p>',
    });
    expect(feetIn(c)).toEqual([['[1]', 'Isla del mar Jónico.'], ['Troya.', 'Ciudad de Asia.']]);
    expect(c[0].blocks[0].foot![0].mark).toBe(4);
    expect(c[0].blocks[0].text).toBe('Volvió a Ítaca [1] y luego a Troya.');
  });

  it('las de un archivo que no está en el orden de lectura', async () => {
    const c = await epub({ a: '<p>Una lira<sup><a href="n.xhtml#n1">1</a></sup> de oro.</p>' }, { n: '<ol><li id="n1">Instrumento de cuerda.</li></ol>' });
    expect(feetIn(c)).toEqual([['lira', 'Instrumento de cuerda.']]);
    expect(plain(c)).toEqual(['Una lira de oro.']);
  });

  it('no toma por notas los enlaces a una página o a un capítulo', async () => {
    const c = await epub({ a: '<p>Véase la página <a href="#page_12">12</a> y el capítulo <a href="#c3">3</a>.</p><p><a id="page_12"></a>12 hombres salieron.</p><h2 id="c3">3</h2><p>Texto del tercero.</p>' });
    expect(feetIn(c)).toEqual([]);
    expect(c.flatMap((x) => x.blocks).some((b) => b.apart)).toBe(false);
  });
});

describe('lo que no es una nota', () => {
  const body = (c: Chapter[]) => c.flatMap((x) => x.blocks).filter((b) => b.apart).map((b) => b.text);
  it('un apartado o un punto de una lista al que lleva su número', async () => {
    const c = await epub({
      a: '<p id="s1">1. Véase el apartado <a href="#s2">2</a> y el punto <a href="#p2">2</a>.</p><p id="s2">2. Aquí sigue el texto, que viene del <a href="#s1">1</a>.</p><ol><li id="p1">Lo primero.</li><li id="p2">Lo segundo.</li></ol>',
    });
    expect([feetIn(c), body(c)]).toEqual([[], []]);
  });
  it('un versículo', async () => {
    for (const sign of [':', ',', '.']) {
      const c = await epub({ a: `<p>Como dice Juan 3${sign}<a href="#v16">16</a> en su libro.</p><p id="v16">16. Porque así fue.</p>` });
      expect([feetIn(c), body(c)]).toEqual([[], []]);
    }
  });
  it('pero sí lo que está bajo un título de notas, o va pegado a la palabra', async () => {
    const c = await epub({ a: '<p>El aedo <a href="#x1">1</a> cantaba.</p><p>Tenía una lira<a href="#y2">2</a> de oro.</p><p id="y2">2. De siete cuerdas.</p><h2>Notas</h2><p id="x1">1. Un cantor.</p>' });
    expect(feetIn(c).map((x) => x[1])).toEqual(['Un cantor.', 'De siete cuerdas.']);
  });
  it('miles de notas no lo hacen lento', async () => {
    const n = Array.from({ length: 3000 }, (_, i) => i + 1);
    const at = performance.now();
    const c = await epub({ a: n.map((i) => `<p>Una frase<sup><a href="#n${i}">${i}</a></sup> del libro.</p>`).join('') + `<h2>Notas</h2><ol>${n.map((i) => `<li id="n${i}">Explica la frase ${i}.</li>`).join('')}</ol>` });
    expect(feetIn(c)).toHaveLength(3000);
    expect(performance.now() - at).toBeLessThan(8000);
  }, 20000);
});

describe('notas a pie de los documentos de oficina', () => {
  it('más de mil, sin dejar su número en el texto', async () => {
    const one = String.raw`Hola{\super\chftn}{\footnote\pard\plain{\super\chftn} Una nota.} mundo.\par `;
    const { doc } = await parseFile(new File([String.raw`{\rtf1\ansi\pard ` + one.repeat(1001) + '}'], 'carta.rtf'));
    expect(new Set(plain(doc.chapters))).toEqual(new Set(['Hola mundo.']));
    expect(feetIn(doc.chapters)).toHaveLength(1001);
  }, 20000);
  it('en RTF', async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Calibri;}}\pard El mar{\super\chftn}{\footnote\pard\plain{\super\chftn} El Egeo, en \'e9poca cl\'e1sica.\par Segundo p\'e1rrafo.} estaba en calma.\par Otro p\'e1rrafo.\par}`;
    const { doc } = await parseFile(new File([rtf], 'carta.rtf'));
    expect(feetIn(doc.chapters)).toEqual([['mar', 'El Egeo, en época clásica. Segundo párrafo.']]);
    expect(plain(doc.chapters)).toEqual(['El mar estaba en calma.', 'Otro párrafo.']);
  });
});

describe('notas a pie de un PDF', () => {
  const line = (str: string, x: number, y: number, h = 10): TextItem => ({ str, x, y, w: str.length * h * 0.5, h });
  const page = (n: number, items: TextItem[]): PageItems => ({ page: n, width: 600, height: 800, items });
  const body = [line('El aedo cantaba en el palacio', 60, 200), line('1', 205, 200, 6), line(' y todos callaban para', 209, 200), line('escucharlo hasta que terminaba la noche.', 60, 213), line('Otro párrafo que sigue a este y que ocupa su propia línea.', 60, 260)];

  it('van con el párrafo que las llama', () => {
    const b = layoutPages([page(1, [...body, line('1', 60, 700, 5), line('Cantor de la Grecia anti-', 64, 700, 8), line('gua, que se acompañaba de una lira.', 60, 711, 8)])]);
    expect(b.map((x) => x.text)).toEqual(['El aedo cantaba en el palacio y todos callaban para escucharlo hasta que terminaba la noche.', 'Otro párrafo que sigue a este y que ocupa su propia línea.']);
    expect(b[0].foot).toMatchObject([{ at: 29, text: 'Cantor de la Grecia antigua, que se acompañaba de una lira.' }]);
    expect(b[0].foot![0].lines!.map((l) => l.page)).toEqual([1, 1]);
    expect(b[1].foot).toBeUndefined();
  });

  it('cada una por separado, aunque una línea empiece por otro número', () => {
    const b = layoutPages([page(1, [...body, line('1 Nació el', 60, 700, 8), line('12 de mayo, según cuentan.', 60, 711, 8), line('2 Otra nota distinta.', 60, 722, 8)])]);
    expect(b[0].foot!.map((f) => f.text)).toEqual(['Nació el 12 de mayo, según cuentan.']);
    // Without a call that can be recognised, with the last paragraph.
    expect(b[1].foot!.map((f) => f.text)).toEqual(['Otra nota distinta.']);
  });

  it('un trozo de un programa no es una nota', () => {
    const b = layoutPages([page(1, [...body, line('7 import re', 60, 700, 8)])]);
    expect(b.some((x) => x.foot)).toBe(false);
  });

  it('una sin punto final sí lo es, y los nombres de un dibujo no', () => {
    const last = (t: string) => layoutPages([page(1, [...body, line(`7 ${t}`, 60, 700, 8)])]).flatMap((x) => x.foot ?? []).map((f) => f.text);
    for (const t of ['Según la edición de Madrid de 1998', 'Work done while at the university']) expect(last(t)).toEqual([t]);
    for (const t of ['Encoder Hidden States', 'Result = model.fit(data, labels here)', 'return the value']) expect(last(t)).toEqual([]);
  });
});

const note = (text: string, at: number) => ({ at, text });
const blocks: Block[] = [
  { type: 'p', text: 'El aedo cantaba en el palacio de Alcínoo. Todos callaban para escucharlo hasta la noche.', foot: [note('Cantor de la Grecia antigua, acompañado de una lira.', 7), note('Ibíd., p. 34.', 86)] },
  { type: 'p', text: 'Después se hizo el silencio en toda la sala.' },
  { type: 'p', text: 'Cantor de la Grecia antigua, acompañado de una lira.', apart: true },
];
const content = (b = blocks): DocContent => ({ id: 'a', chapters: [{ title: '', blocks: b }] });
const feet = (o: Partial<Feet> = {}): Feet => ({ mode: 'other', when: 'block', cites: true, refs: false, ...o });
const book = { lang: 'es', form: 'book' } as const;
const said = (c: DocContent) => segmentBlocks(c.chapters[0].blocks, 'es').map((s) => saidOf(c, s, { source: 's', engine: 'e', id: 'demodoco', name: '', lang: 'es' }, { skipCitations: true, skipUrls: true, skipParens: false })).filter(Boolean);

describe('cómo se leen', () => {
  it('según el documento y lo que se haya elegido para él', () => {
    expect(feetOf(book)).toMatchObject({ mode: 'other', refs: false });
    expect(feetOf({ lang: 'es', form: 'paper' })).toMatchObject({ mode: 'off', refs: true });
    expect(feetOf({ lang: 'es', form: 'paper', feet: 'same' })).toMatchObject({ mode: 'same' });
  });

  it('al acabar el párrafo o al acabar la frase, y nunca dos veces', () => {
    const [a, b] = ['El aedo cantaba en el palacio de Alcínoo.', 'Todos callaban para escucharlo hasta la noche.'];
    const n = ['Nota a pie de página.', 'Cantor de la Grecia antigua, acompañado de una lira.'];
    const last = 'Después se hizo el silencio en toda la sala.';
    expect(said(withFeet(content(), book, feet({ mode: 'same' })))).toEqual([a, b, ...n, last]);
    expect(said(withFeet(content(), book, feet({ mode: 'same', when: 'sentence' })))).toEqual([a, ...n, b, last]);
    expect(said(withFeet(content(), book, feet({ mode: 'off' })))).toEqual([a, b, last]);
  });

  it('no se ven dos veces en el mismo capítulo', () => {
    const [p, , back] = blocks;
    const all = [p, { type: 'p', text: 'FOOTNOTES:', apart: true } as Block, { ...back, text: `[1] ${back.text} ↩` }];
    expect([...twice(withFeet(content(all), book, feet()).chapters[0].blocks)].sort()).toEqual([1, 2]);
    // Where they are not read, they have to be somewhere.
    expect(twice(withFeet(content(all), book, feet({ mode: 'off' })).chapters[0].blocks).size).toBe(0);
  });

  it('un libro sin notas es el mismo objeto de antes', () => {
    const c = content([blocks[1]]);
    expect(withFeet(c, book, feet()).chapters[0]).toBe(c.chapters[0]);
    expect(withFeet(c, book, feet()).feet).toBeUndefined();
  });

  it('el número que llama a una nota se ve, pero no se dice', () => {
    const c = withFeet(content([{ type: 'p', text: 'Volvió a su casa 101 después de veinte años de viaje.', foot: [{ at: 20, mark: 3, text: 'En Ítaca, una isla.' }] }]), book, feet({ mode: 'off' }));
    expect(said(c)).toEqual(['Volvió a su casa después de veinte años de viaje.']);
    expect(segmentBlocks(c.chapters[0].blocks)[0].text).toContain('101');
  });

  it('sin la bibliografía, y con lo que viene detrás', () => {
    const c = content([{ type: 'h2', text: 'References' }, { type: 'p', text: '[1] A. Author. A title. 2020.' }, { type: 'h2', text: 'A Appendix' }, { type: 'p', text: 'More details of the experiments.' }]);
    expect(said(withFeet(c, { lang: 'en', form: 'paper' }, feet({ refs: true })))).toEqual(['A Appendix', 'More details of the experiments.']);
  });

  it('distingue las que solo son citas', () => {
    for (const x of ['Ibíd., p. 34.', 'García Gual, Historia mínima de la mitología, Madrid, 2014, pp. 12-15.', 'https://github.com/openai/gpt-3', 'Op. cit., p. 144.', 'Véase cap. 3.']) expect([x, onlyCites(x)]).toEqual([x, true]);
    for (const x of ['Cantor de la Grecia antigua.', 'El autor se refiere aquí a la batalla de 1492, que no aparece en las crónicas.', 'We used values of 2.8 and 3.7 TFLOPS.', 'Louis XII, King of France, born 1462, died 1515.']) expect([x, onlyCites(x)]).toEqual([x, false]);
  });
});

describe('los sitios', () => {
  const c = withFeet(content(), book, feet({ cites: false }));
  const [b] = c.chapters[0].blocks;
  const segs = segmentBlocks(c.chapters[0].blocks, 'es');

  it('los del texto son los mismos con notas y sin ellas', () => {
    const before = segmentBlocks(blocks.map(({ type, text }) => ({ type, text })), 'es');
    expect(segs.filter((s) => s.foot === undefined).map((s) => [s.block, s.from, s.to])).toEqual(before.map((s) => [s.block, s.from, s.to]));
  });
  it('se encuentra cada frase por el suyo', () => {
    for (const s of segs) expect(segs[segmentAt(segs, s)]).toBe(s);
  });
  it('si su nota deja de leerse, sigue por donde iba a seguir', () => {
    const at = (o: Partial<Feet>) => segmentBlocks(withFeet(content(), book, feet(o)).chapters[0].blocks, 'es');
    for (const when of ['sentence', 'block'] as const) {
      const all = at({ cites: false, when });
      const off = at({ mode: 'off' });
      const first = all.find((s) => s.foot === 0 && !s.label)!;
      expect([when, off[segmentAt(off, first)].text]).toEqual([when, when === 'sentence' ? 'Todos callaban para escucharlo hasta la noche.' : 'Después se hizo el silencio en toda la sala.']);
      // Only from its place, without what it was after: at least the paragraph is not skipped.
      expect(off[segmentAt(off, { block: 0, from: first.from })].block).toBe(0);
    }
  });
  it('el de una nota no cambia si se deja de leer otra de antes', () => {
    const two = [{ ...blocks[0], foot: [...blocks[0].foot!].reverse().map((f, i) => ({ ...f, at: i ? 86 : 7 })) }];
    const at = (cites: boolean) => segmentBlocks(withFeet(content(two), book, feet({ cites })).chapters[0].blocks, 'es');
    const [all, some] = [at(false), at(true)];
    const s = all.find((x) => x.text.startsWith('Cantor'))!;
    expect(some[segmentAt(some, s)].text).toBe(s.text);
    // And if it is the one that goes away, the next one comes.
    expect(some[segmentAt(some, all.find((x) => x.text.startsWith('Ibíd'))!)]).toMatchObject({ label: true });
  });
  it('se encuentra en una traducción, y en otro aparato se vuelve a la frase que la llama', () => {
    const d = { id: 'a', lang: 'es', form: 'book', tongue: { to: 'en', on: true } } as unknown as DocMeta;
    const m = withFeet(merge(content(), [{ doc: 'a', to: 'en', chapter: 0, blocks: { 0: 'The singer sang in the palace of Alcinous. All were silent to hear him.', [FOOT]: 'A singer of ancient Greece, with a lyre.', [2 * FOOT]: 'Ibid., p. 34.' } } as never]), d, feet({ when: 'sentence' }));
    const there = segmentBlocks(m.chapters[0].blocks, 'en');
    const here = segmentBlocks(withFeet(content(), book, feet({ when: 'sentence' })).chapters[0].blocks, 'es');
    const s = here.find((x) => x.foot === 0 && !x.label)!;
    expect(there[segmentAt(there, into({ chapter: 0, ...placeAt(s) }, m, d))].text).toBe('A singer of ancient Greece, with a lyre.');
    const p = outside({ chapter: 0, ...placeAt(s) });
    expect(p).not.toHaveProperty('after');
    expect(here[segmentAt(here, p)].text).toBe('El aedo cantaba en el palacio de Alcínoo.');
  });
  it('los de una nota llevan a sus líneas', () => {
    const s = segs.find((x) => x.foot === 1 && !x.label)!;
    expect(s.from).toBe(footStart(b, 1));
    expect(printed(b, s)).toMatchObject({ from: 0, to: s.text.length });
  });
  it('las traducidas siguen a su párrafo, y las que faltan no se leen', () => {
    const m = merge(content(), [{ doc: 'a', to: 'en', chapter: 0, blocks: { 0: 'The aoidos sang.', [FOOT]: 'A singer.' } } as never]);
    expect(m.chapters[0].blocks[0].foot).toMatchObject([{ text: 'A singer.' }, { raw: true }]);
    expect(withFeet(m, book, feet({ cites: false })).chapters[0].blocks[0].foot).toHaveLength(1);
  });
});

describe('la voz de las notas', () => {
  const list = [['demodoco', 'm', 'es'], ['anite', 'f', 'es'], ['otra', 'f', 'es-MX'], ['emma', 'f', 'en']].map(([id, gender, lang]) => ({ engine: 'e', id, gender: gender as 'f' | 'm', lang }));
  const v = (id: string): VoiceRef => ({ source: 's', engine: 'e', id, name: id, lang: 'es' });
  it('es la del otro sexo en el mismo idioma', () => {
    expect(otherVoice(v('demodoco'), undefined, list)).toBe('anite');
    expect(otherVoice(v('anite'), undefined, list)).toBe('demodoco');
    expect(otherVoice(v('emma'), undefined, list)).toBeUndefined();
  });
  it('o la elegida, si es del mismo motor', () => {
    expect(otherVoice(v('demodoco'), 'e|otra', list)).toBe('otra');
    expect(otherVoice(v('demodoco'), 'x|otra', list)).toBe('anite');
  });
  it('sin otra voz, avisa la misma', () => {
    const c = withFeet(content(), book, feet());
    const s = segmentBlocks(c.chapters[0].blocks, 'es').find((x) => x.label)!;
    const device = { ...v('x'), source: 'device' };
    expect(voiceIn(c, s, device)).toBe(device);
    expect(saidOf(c, s, device, { skipCitations: true, skipUrls: true, skipParens: false })).toBe('Nota a pie de página.');
  });
});
