import { describe, expect, it } from 'vitest';
import { layoutPages, rectsFor, type PageItems, type TextItem } from '../src/lib/parse/layout';

const W = 600;
const H = 800;
const line = (str: string, x: number, y: number, h = 10, bold = false): TextItem => ({ str, x, y, w: str.length * h * 0.5, h, bold });
const page = (n: number, items: TextItem[]): PageItems => ({ page: n, width: W, height: H, items });
const col = (texts: string[], x: number, y: number, step = 13) => texts.map((t, i) => line(t, x, y + i * step));

describe('layoutPages', () => {
  it('une líneas en párrafos y deshace los guiones', () => {
    const b = layoutPages([page(1, col(['El aedo tomó la lira y comenzó a can-', 'tar con una voz clara que llenó todo el sa-', 'lón. Nadie se movió.'], 60, 200))]);
    expect(b).toHaveLength(1);
    expect(b[0].text).toBe('El aedo tomó la lira y comenzó a cantar con una voz clara que llenó todo el salón. Nadie se movió.');
  });
  it('lee dos columnas en orden', () => {
    const left = Array.from({ length: 8 }, (_, i) => `izquierda linea numero ${i} texto`);
    const right = Array.from({ length: 8 }, (_, i) => `derecha linea numero ${i} texto`);
    const b = layoutPages([page(1, [line('Un título que ocupa las dos columnas del texto', 60, 80, 18), ...col(left, 50, 200), ...col(right, 320, 200)])]);
    const all = b.map((x) => x.text).join(' ');
    expect(b[0].type).toBe('h1');
    expect(all.indexOf('izquierda linea numero 7')).toBeLessThan(all.indexOf('derecha linea numero 0'));
  });
  it('quita cabeceras, pies y números de página repetidos', () => {
    const pages = Array.from({ length: 6 }, (_, i) =>
      page(i + 1, [line('La Odisea', 250, 30), ...col([`Contenido propio de esta hoja, número ${'abcdef'[i]}, que termina aquí.`], 60, 300), line(String(i + 1), 300, 770)]),
    );
    const all = layoutPages(pages).map((b) => b.text).join('|');
    expect(all).not.toContain('Odisea');
    expect(all).not.toMatch(/\|\d/);
    expect(all).toContain('número f');
  });
  it('continúa un párrafo en la página siguiente', () => {
    const b = layoutPages([
      page(1, col(['Primera línea bastante larga del párrafo que sigue', 'y que no termina en esta página porque continúa'], 60, 640)),
      page(2, col(['en la siguiente, donde por fin acaba.'], 60, 100)),
    ]);
    expect(b).toHaveLength(1);
    expect(b[0].lines!.map((l) => l.page)).toEqual([1, 1, 2]);
  });
  it('separa párrafos por sangría', () => {
    const b = layoutPages([page(1, [
      line('Primera línea de un párrafo que ocupa todo el ancho dis', 60, 200),
      line('ponible y que termina justo al llegar al borde final uno.', 60, 213),
      line('Segundo párrafo, que empieza con sangría y también es', 80, 226),
      line('largo hasta el borde derecho de la caja de texto entera.', 60, 239),
    ])]);
    expect(b).toHaveLength(2);
  });
  it('sitúa una frase sobre la página', () => {
    const [b] = layoutPages([page(1, col(['Primera frase corta. Segunda frase que', 'sigue en la línea de abajo.'], 60, 200))]);
    const at = b.text.indexOf('Segunda');
    const r = rectsFor(b.lines, at, b.text.length);
    expect(r).toHaveLength(2);
    expect(r[0].x).toBeGreaterThan(60);
    expect(r[1].x).toBe(60);
  });
  it('no lee las notas al pie ni sus llamadas, y conserva las potencias', () => {
    const text = [
      line('El tratado se firmó en la ciudad', 60, 400),
      { str: '3', x: 222, y: 400, w: 3, h: 6 },
      line('y ocupó 10', 230, 400),
      { str: '6', x: 281, y: 400, w: 3, h: 6 },
      line('hectáreas de campo que', 290, 400),
      line('se repartieron después entre todos los vecinos.', 60, 413),
      line('3 Véase el archivo municipal, legajo segundo.', 60, 700, 7),
      line('Consultado el verano pasado.', 60, 709, 7),
    ];
    const b = layoutPages([page(1, text)]);
    expect(b.map((x) => x.text)).toEqual(['El tratado se firmó en la ciudad y ocupó 106 hectáreas de campo que se repartieron después entre todos los vecinos.']);
  });
  it('reconoce títulos, capítulos y artículos aunque estén escritos como el resto', () => {
    const b = layoutPages([page(1, [
      line('CAPÍTULO I', 260, 100, 9),
      line('Artículo 1. Objeto.', 60, 140),
      line('Esta norma regula la lectura en voz alta de los textos.', 60, 180),
      line('Capítulo 5 trata de otra cosa y por eso es una frase.', 60, 220),
    ])]);
    expect(b.map((x) => x.type)).toEqual(['h2', 'h3', 'p', 'p']);
  });
  it('cierra las palabras partidas por una ligadura si aparecen enteras en otro sitio', () => {
    const b = layoutPages([page(1, col(['Un cambio signifi cativa, un défi majeur y otra vez', 'la palabra significativa entera.'], 60, 200))]);
    expect(b[0].text).toContain('cambio significativa, un défi majeur');
  });
  it('separa columnas aunque un recuadro las cruce', () => {
    const left = Array.from({ length: 12 }, (_, i) => `izquierda linea numero ${i} con texto`);
    const right = Array.from({ length: 12 }, (_, i) => `derecha linea numero ${i} con texto`);
    const all = layoutPages([page(1, [...col(left, 50, 200), ...col(right, 310, 200), line('AVISO QUE CRUZA', 240, 265)])]).map((x) => x.text).join(' ');
    expect(all.indexOf('izquierda linea numero 11')).toBeLessThan(all.indexOf('derecha linea numero 0'));
  });
});
