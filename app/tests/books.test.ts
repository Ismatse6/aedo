import { describe, expect, it } from 'vitest';
import { classify, findIsbn, findPublisher, findYear, fromFileName, genresFrom } from '../src/lib/books';
import { best, sameTitle } from '../src/lib/catalog';
import { arrange, authorKey, matches, NONE, options, shelve, surname, wishOf } from '../src/lib/filters';
import { padWav } from '../src/lib/device';
import { merge } from '../src/lib/enrich';
import { unread } from '../src/lib/suggest';
import type { DocMeta } from '../src/lib/types';

const doc = (o: Partial<DocMeta>): DocMeta => ({ id: o.title ?? 'x', title: 'x', kind: 'pdf', lang: 'es', addedAt: 1, chars: 1, chapterOffsets: [0], position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: false, form: 'book', ...o });

describe('las baldas', () => {
  const docs = [
    doc({ title: 'Rayuela', author: 'Julio Cortázar', year: 1963, genres: ['novel', 'classics'], tags: ['París', 'prestado'], progress: 0.5 }),
    doc({ title: 'Bestiario', author: 'Cortázar, Julio', year: 1951, tags: ['prestado'], finishedAt: 3 }),
    doc({ title: 'Dune', author: 'Frank Herbert', year: 1965, genres: ['scifi'], lang: 'en-US' }),
    doc({ title: 'Factura', form: 'document' }),
  ];
  const shelves = (g: Parameters<typeof shelve>[1], s: Parameters<typeof shelve>[2] = 'recent') => shelve(docs, g, s).map((x) => [x.key, x.docs.map((d) => d.title)]);
  it('sin grupos, una sola, salvo si se ordena por autor o por año', () => {
    expect(shelves('none')).toEqual([['', ['Rayuela', 'Bestiario', 'Dune', 'Factura']]]);
    expect(shelves('none', 'author').map(([k]) => k)).toEqual(['Julio Cortázar', 'Frank Herbert', '']);
    expect(shelves('none', 'year').map(([k]) => k)).toEqual(['1960', '1950', '']);
    expect(shelve([], 'author', 'recent')).toEqual([]);
  });
  it('un autor es el mismo aunque esté escrito de dos maneras', () => {
    expect(shelves('author', 'title')).toEqual([['Julio Cortázar', ['Rayuela', 'Bestiario']], ['Frank Herbert', ['Dune']], ['', ['Factura']]]);
  });
  it('cada libro está una vez, menos con las etiquetas, que son de quien las pone', () => {
    expect(shelves('genre').flatMap(([, d]) => d)).toHaveLength(4);
    expect(shelves('tag')).toEqual([['París', ['Rayuela']], ['prestado', ['Rayuela', 'Bestiario']], ['', ['Dune', 'Factura']]]);
  });
  it('lo que se está leyendo va delante', () => {
    expect(shelves('status').map(([k]) => k)).toEqual(['reading', 'unread', 'finished']);
    expect(shelves('form').map(([k]) => k)).toEqual(['book', 'document']);
    expect(shelves('decade').map(([k]) => k)).toEqual(['1960', '1950', '']);
    expect(shelves('lang').map(([k]) => k).sort()).toEqual(['en', 'es']);
  });
});

describe('reconocer un libro', () => {
  const credits = 'Título original: Dune\nPrimera edición: marzo de 2003\n© 1965, Frank Herbert\nTodos los derechos reservados\nISBN: 978-0-441-01359-3\nEditorial Debolsillo';
  it('distingue libros, artículos científicos y otros documentos', () => {
    expect(classify({ kind: 'pdf', title: 'Dune', author: 'Frank Herbert', chars: 900000, front: credits })).toBe('book');
    expect(classify({ kind: 'epub', title: 'Alicia', chars: 140000, front: '' })).toBe('book');
    expect(classify({ kind: 'pdf', title: 'Attention', chars: 40000, front: 'Attention Is All You Need\na@google.com\nAbstract\nThe dominant…\narXiv:1706.03762', headings: ['References'] })).toBe('paper');
    expect(classify({ kind: 'pdf', title: 'Factura', chars: 900, front: 'Factura 2024/31\nTotal: 41,20 €' })).toBe('document');
    expect(classify({ kind: 'pdf', title: 'Ley', chars: 300000, front: 'BOLETÍN OFICIAL DEL ESTADO\nArtículo 1. Objeto', facts: { pages: 200 } })).toBe('document');
    expect(classify({ kind: 'pdf', title: 'Tema 3', chars: 20000, front: 'Tema 3', facts: { landscape: true, pages: 60 } })).toBe('document');
    expect(classify({ kind: 'web', title: 'Noticia', chars: 9000, front: '' })).toBe('article');
  });
  it('lee los créditos', () => {
    expect(findIsbn(credits)).toBe('9780441013593');
    expect(findIsbn('ISBN 978-0-441-01359-4')).toBeUndefined();
    expect(findIsbn('ISBN-10: 0-306-40615-2')).toBe('0306406152');
    expect(findYear('First published 1851. This edition © 2010')).toBe(1851);
    expect(findYear('Copyright © 1965, 1993 by Herbert')).toBe(1965);
    expect(findYear('Tel. 1965 1234')).toBeUndefined();
    expect(findPublisher(credits)).toBe('Editorial Debolsillo');
    expect(findPublisher('Published by Penguin Random House in 1999')).toBe('Penguin Random House');
  });
  it('entiende los nombres de archivo', () => {
    expect(fromFileName('Frank Herbert - Dune (1965) [z-lib.org].pdf')).toContainEqual({ title: 'Dune', author: 'Frank Herbert', year: 1965 });
    expect(fromFileName('La_sombra_del_viento.epub')[0].title).toBe('La sombra del viento');
    expect(fromFileName('Rayuela (Julio Cortázar).pdf')).toContainEqual({ title: 'Rayuela', author: 'Julio Cortázar', year: undefined });
    expect(fromFileName('cien-años-de-soledad.pdf')[0].title).toBe('cien años de soledad');
  });
  it('resume las materias en géneros', () => {
    expect(genresFrom(['Dune (Imaginary place)', 'Fiction', 'Science fiction', 'Fiction, science fiction, general', 'Hugo Award Winner'])[0]).toBe('scifi');
    expect(genresFrom(['Whaling -- Fiction', 'Sea stories', 'Adventure stories', 'Ship captains -- Fiction', 'Whales -- Fiction'])).toEqual(['adventure', 'novel']);
    expect(genresFrom(['Algorithms', 'Computer programming'])).toEqual(['computing']);
    expect(genresFrom(['Non-fiction', 'World War, 1939-1945', 'History'])).toEqual(['history']);
    expect(genresFrom([])).toEqual([]);
  });
});

describe('el catálogo', () => {
  const row = (title: string, author: string, n: number, year?: number) => ({ key: `/works/${title}${n}`, title, author_name: [author], edition_count: n, first_publish_year: year });
  it('elige la ficha completa y la fecha más antigua', () => {
    const r = best([row('The History of the Decline and Fall of the Roman Empire', 'Edward Gibbon', 715, 2000), row('The history of the decline and fall of the Roman Empire', 'Edward Gibbon', 23, 1776)], 'History of the Decline and Fall of the Roman Empire', 'Edward Gibbon');
    expect(r).toMatchObject({ edition_count: 715, first_publish_year: 1776 });
  });
  it('no confunde un libro con otro', () => {
    expect(best([row('Dune Messiah', 'Frank Herbert', 90, 1969)], 'Dune', 'Frank Herbert')).toBeUndefined();
    expect(best([row('Dune', 'Otra Persona', 90, 1969)], 'Dune', 'Frank Herbert')).toBeUndefined();
    // Un título de una palabra y sin autor podría ser cualquiera.
    expect(best([row('Informe', 'Alguien', 3, 1969)], 'Informe')).toBeUndefined();
    expect(sameTitle('Frankenstein; or, The Modern Prometheus', 'Frankenstein')).toBe(true);
  });
  it('no pisa lo que ha escrito la persona', () => {
    const found = { work: '/works/1', title: 'Dune', author: 'Frank Herbert', year: 1965, genres: ['scifi' as const], publisher: 'Ace', byIsbn: false };
    expect(merge(doc({ title: 'dune_final', named: true, year: 2005 }), found)).toMatchObject({ title: 'Dune', author: 'Frank Herbert', year: 1965, genres: ['scifi'] });
    const kept = merge(doc({ title: 'Mi Dune', author: 'F. H.', year: 2005, own: ['title', 'year', 'genres'] }), found);
    for (const k of ['title', 'author', 'year', 'genres', 'publisher']) expect(kept).not.toHaveProperty(k);
  });
  it('no sugiere lo que ya está en la biblioteca', () => {
    const f = (title: string, work = title) => ({ work, title, genres: [], author: 'A' });
    expect(unread([f('Dune'), f('Ubik'), f('Ubik: a novel', 'otra')], [doc({ title: 'DUNE' })]).map((x) => x.title)).toEqual(['Ubik']);
    // El que ya tiene en su idioma original tampoco.
    expect(unread([{ ...f('Mil novecientos ochenta y cuatro'), original: '1984' }], [doc({ title: '1984' })])).toEqual([]);
  });
});

describe('los filtros', () => {
  const docs = [
    doc({ title: 'Dune', author: 'Frank Herbert', year: 1965, genres: ['scifi', 'novel'], tags: ['desierto'], favorite: true }),
    doc({ title: 'Rayuela', author: 'Julio Cortázar', year: 1963, genres: ['novel'], progress: 0.4 }),
    doc({ title: 'Quijote', author: 'Cervantes Saavedra, Miguel de', year: 1605, genres: ['novel'] }),
    doc({ title: 'Novelas ejemplares', author: 'Miguel de Cervantes Saavedra', year: 1613, genres: ['stories'] }),
    doc({ title: 'Factura', form: 'document' }),
  ];
  const names = (f: object, s: 'title' | 'author' | 'year' = 'title') => arrange(docs, { ...NONE, ...f }, s).map((d) => d.title);
  it('combina autor, década, género y etiquetas', () => {
    expect(names({ years: [1960, 1969] })).toEqual(['Dune', 'Rayuela']);
    expect(names({ years: [1960, 1969], genres: ['scifi'] })).toEqual(['Dune']);
    expect(names({ genres: ['scifi', 'stories'] })).toEqual(['Dune', 'Novelas ejemplares']);
    expect(names({ authors: ['Miguel de Cervantes Saavedra'] })).toEqual(['Novelas ejemplares', 'Quijote']);
    expect(names({ status: ['reading'] })).toEqual(['Rayuela']);
    expect(names({ favorite: true })).toEqual(['Dune']);
    expect(names({ q: 'cortazar 1963' })).toEqual(['Rayuela']);
    expect(matches(docs[0], { ...NONE, tags: ['mar'] })).toBe(false);
  });
  it('ordena por apellido y deja al final lo que no tiene fecha', () => {
    expect(names({}, 'year')).toEqual(['Dune', 'Rayuela', 'Novelas ejemplares', 'Quijote', 'Factura']);
    expect(names({}, 'author').at(-1)).toBe('Factura');
    expect(surname('Julio Cortázar')).toBe('Cortázar Julio Cortázar');
    expect(authorKey('Cervantes Saavedra, Miguel de')).toBe(authorKey('Miguel de Cervantes Saavedra'));
  });
  it('cuenta lo que hay y sabe qué pedir al catálogo', () => {
    expect(options(docs).authors.find((a) => a.value.includes('Cervantes'))?.n).toBe(2);
    expect(options(docs).decades.map((d) => d.value)).toEqual(['1960', '1610', '1600']);
    expect(wishOf({ ...NONE, genres: ['scifi'], years: [1960, 1969] }, 'es')).toEqual({ genre: 'scifi', years: [1960, 1969], author: undefined, lang: 'es' });
    expect(wishOf({ ...NONE, favorite: true }, 'es')).toBeNull();
  });
});

it('alarga con silencio lo que dice el teléfono', () => {
  const b = new ArrayBuffer(44 + 48000);
  const v = new DataView(b);
  [0x52494646, 0, 0x57415645, 0x666d7420].forEach((x, i) => v.setUint32(i * 4, x));
  v.setUint32(16, 16, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint32(36, 0x64617461); v.setUint32(40, 48000, true);
  const r = padWav(b, 0.5);
  expect(r.seconds).toBeCloseTo(1.5);
  expect(r.data.byteLength).toBe(44 + 72000);
});

it('de dos fichas de la misma obra vale la fecha más antigua', async () => {
  const { unread } = await import('../src/lib/suggest');
  const f = (work: string, title: string, year: number) => ({ work, title, year, author: 'Herman Melville', genres: [] });
  expect(unread([f('/a', 'The Confidence-Man', 1964), f('/b', 'The Confidence-Man', 1857), f('/c', 'Typee', 1846)], [])).toMatchObject([{ work: '/a', year: 1857 }, { title: 'Typee' }]);
});
