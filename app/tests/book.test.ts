// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { tidyTitle } from '../src/lib/library';
import { blocksFromHtml, dropBookContents } from '../src/lib/parse/html';

const read = (html: string) => {
  const { body } = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  dropBookContents(body);
  return blocksFromHtml(body).map((b) => b.text);
};
const names = ['La partida', 'El faro', 'La tormenta', 'El regreso', 'La carta'];
const link = (n: string, i: number) => `<a href="cap${i}.xhtml#c">${n}</a>`;

describe('índice de un libro electrónico', () => {
  it('se quita con su título, sea una lista, una tabla o párrafos', () => {
    const end = '<p>Llegó al faro una tarde de noviembre.</p>';
    expect(read(`<h2>Índice</h2><ul>${names.map((n, i) => `<li>${link(n, i)}</li>`).join('')}</ul>${end}`)).toEqual(['Llegó al faro una tarde de noviembre.']);
    expect(read(`<h2>Contents</h2><div><table>${names.map((n, i) => `<tr><td>${link(`CHAPTER ${i}.`, i)}</td><td>${n}</td></tr>`).join('')}</table></div>${end}`)).toEqual(['Llegó al faro una tarde de noviembre.']);
    expect(read(`<p>Primera nota.</p>${names.map((n, i) => (i === 2 ? '<p>Segunda parte</p>' : '') + `<p>${link(n, i)}</p>`).join('')}<h2>La partida</h2>${end}`)).toEqual(['Primera nota.', 'La partida', 'Llegó al faro una tarde de noviembre.']);
    expect(read(`<h2>List of Illustrations.</h2><table>${names.map((n, i) => `<tr><td>${n}</td><td><a href="c.xhtml#p${i}">${i * 9 + 1}</a></td></tr>`).join('')}</table>${end}`)).toEqual(['Llegó al faro una tarde de noviembre.']);
    expect(read(`<p>CAPÍTULOS: ${['I', 'II', 'III', 'IV', 'V'].map(link).join(', ')}</p>${end}`)).toEqual(['Llegó al faro una tarde de noviembre.']);
  });

  it('no lee la descripción de los dibujos que faltan', () => {
    expect(read('<div><span id="img_images_002.jpg">Logotipo del editor</span></div><p>Canta, <span id="x1">oh Musa</span>.</p>')).toEqual(['Canta, oh Musa.']);
  });

  it('no se lleva las notas, las listas del texto ni los enlaces a la web', () => {
    const notes = names.map((n, i) => `<p><a href="cap1.xhtml#r${i}">${i + 1}</a>. ${n}, en la edición de 1905.</p>`).join('');
    expect(read(notes)).toHaveLength(5);
    expect(read(`<ul>${names.map((n) => `<li>${n}</li>`).join('')}</ul>`)).toHaveLength(5);
    expect(read(`<ul>${names.map((n) => `<li><a href="https://example.org">${n}</a></li>`).join('')}</ul>`)).toHaveLength(5);
    expect(read(`<ul>${names.slice(0, 3).map((n, i) => `<li>${link(n, i)}</li>`).join('')}</ul>`)).toHaveLength(3);
  });
});

it('quita el punto final de un título, no el de una abreviatura', () => {
  expect(['Constitución Española.', 'Historia de Roma, vol.', 'Acme S.A.', 'Y entonces...', '  Dos\n líneas '].map(tidyTitle)).toEqual(['Constitución Española', 'Historia de Roma, vol.', 'Acme S.A.', 'Y entonces...', 'Dos líneas']);
});
