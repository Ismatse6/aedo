import { describe, expect, it } from 'vitest';
import { layoutPages, type TextItem } from '../src/lib/parse/layout';
import { chaptersFromHeadings, chaptersFromMarks } from '../src/lib/parse/pdf';
import type { Block, BlockType } from '../src/lib/types';

const b = (type: BlockType, text: string, page = 1, y = 100): Block => ({ type, text, lines: [{ page, x: 60, y, w: 300, h: 10, from: 0, to: text.length }] });
const shape = (c: { title: string; blocks: Block[] }[]) => c.map((x) => [x.title, x.blocks.length]);

describe('capítulos de un PDF', () => {
  it('encuentra un título numerado aunque el índice no lleve el número', () => {
    const blocks = [b('h1', 'Un artículo'), b('h3', '1 Introduction', 2, 80), b('p', 'Texto.', 2, 120), b('p', 'Más.', 2, 160), b('h3', '2 Background', 2, 300), b('p', 'Fin.', 2, 340)];
    expect(shape(chaptersFromMarks(blocks, [{ title: 'Introduction', page: 2 }, { title: 'Background', page: 2 }]))).toEqual([['', 1], ['Introduction', 3], ['Background', 2]]);
  });
  it('usa la altura en la página si el título no coincide', () => {
    const blocks = [b('p', 'Uno.', 1, 80), b('p', 'Dos.', 1, 200), b('p', 'Tres.', 1, 400)];
    expect(shape(chaptersFromMarks(blocks, [{ title: 'Portada', page: 1, y: 70 }, { title: 'Otra cosa', page: 1, y: 390 }]))).toEqual([['Portada', 2], ['Otra cosa', 1]]);
  });
  it('sin índice, se guía por los títulos numerados', () => {
    const sec = (n: number) => [b('h3', `${n}. Sección`), b('p', 'a'), b('p', 'b'), b('p', 'c')];
    const c = chaptersFromHeadings([b('h2', 'Título'), b('p', 'Resumen'), ...sec(1), ...sec(2), ...sec(3), b('h3', 'References'), b('p', '[1] Alguien')]);
    expect(c.map((x) => x.title)).toEqual(['', '1. Sección', '2. Sección', '3. Sección', 'References']);
  });
});

describe('lo que no se debe leer', () => {
  const line = (str: string, y: number, h = 10): TextItem => ({ str, x: 60, y, w: str.length * h * 0.5, h });
  const text = (items: TextItem[]) => layoutPages([{ page: 1, width: 600, height: 800, items }]).map((x) => x.text);
  it('quita las etiquetas de las figuras y une el párrafo que cortaban', () => {
    const t = text([
      line('Este párrafo es bastante largo y queda cortado por una figura', 200), line('que ocupa el centro de la hoja, de modo que la segunda mitad', 213),
      line('20 40 60', 300, 7), line('weight layer', 320, 7), line('Figura 1. Un esquema del método.', 340, 9), line('aparece debajo y termina aquí.', 420),
    ]);
    expect(t).toHaveLength(2);
    expect(t[0]).toMatch(/la segunda mitad aparece debajo y termina aquí\.$/);
    expect(t[1]).toMatch(/^Figura 1/);
  });
  it('quita un índice impreso con puntos', () => {
    const t = text([...['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco'].map((s, i) => line(`${s} . . . . . . . . . . . . . . ${i + 3}`, 200 + i * 14)), line('El texto empieza aquí.', 400)]);
    expect(t).toEqual(['El texto empieza aquí.']);
  });
});
