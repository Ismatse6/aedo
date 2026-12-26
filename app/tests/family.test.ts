import { describe, expect, it } from 'vitest';
import { shownBy } from '../src/lib/family';
import { bookOf, isPrivate, shelf } from '../src/lib/shared';
import type { DocMeta, Note, SharedBook } from '../src/lib/types';

const NOW = Date.UTC(2026, 11, 26, 18, 42, 13);
const doc = (o: Partial<DocMeta>): DocMeta => ({ id: 'x', title: 'Ilíada', author: 'Homero', kind: 'epub', lang: 'es', addedAt: 1, openedAt: NOW, chars: 100, chapterOffsets: [0], position: { chapter: 0, segment: 0 }, progress: 0.4, hasOriginal: false, form: 'book', ...o });

describe('lo que se enseña a la familia', () => {
  it('sin permiso, nada', () => {
    expect(shownBy([doc({})])).toEqual({});
    expect(shownBy([doc({})], { reading: false, books: false })).toEqual({});
  });

  it('solo libros, y nunca los que uno se guarda', () => {
    const docs = [doc({}), doc({ title: 'Análisis de sangre', form: 'document' }), doc({ title: 'Artículo', form: 'paper' }), doc({ title: 'Regalo', hidden: true }), doc({ title: 'Sin saber', form: undefined })];
    const s = shownBy(docs, { reading: true, books: true }, NOW);
    expect(s.reading!.map((b) => b.title)).toEqual(['Ilíada']);
    expect(s.books!.map((b) => b.title)).toEqual(['Ilíada']);
  });

  it('por dónde va, con la hora justa, y no lo que se dejó hace mucho o se terminó', () => {
    const docs = [doc({}), doc({ title: 'Viejo', openedAt: NOW - 1e10 }), doc({ title: 'Hecho', finishedAt: 5 }), doc({ title: 'Sin empezar', progress: 0 })];
    expect(shownBy(docs, { reading: true }, NOW)).toEqual({ reading: [{ title: 'Ilíada', author: 'Homero', book: undefined, progress: 40, at: Date.UTC(2026, 11, 26, 18) }] });
  });

  it('un libro que en el servidor es solo mío no se enseña, lo sepa este dispositivo o se lo diga el servidor', () => {
    const on = (o: Partial<SharedBook>) => ({ id: 'pub', title: 'Diario', ...o }) as SharedBook;
    const names = (d: Partial<DocMeta>, books: SharedBook[] = []) => {
      shelf.set({ server: 's', state: 'ready', books });
      return shownBy([doc(d)], { books: true }, NOW).books!.length;
    };
    const shared = { server: 's', id: 'pub' };
    expect(names({ shared })).toBe(1);
    expect(names({ shared: { ...shared, private: true } })).toBe(0);
    expect(names({ share: 's', shareMine: true })).toBe(0);
    // Hidden from another device of mine: this one still has the name it had for everyone.
    const mine = on({ id: 'x1', private: true, twin: 'pub', mine: true });
    expect(names({ shared }, [mine])).toBe(0);
    expect(bookOf(doc({ shared }))).toBe(mine);
    // The same file, that this device got on its own.
    expect(names({ file: 'diario.epub|9' }, [{ ...mine, file: 'diario.epub|9' }])).toBe(0);
    // Someone else has it for everyone: mine goes on being mine.
    expect(names({ shared }, [on({ mine: false }), mine])).toBe(0);
    // Shown to everyone again from another device of mine. If it is of someone else, it is not that one.
    const kept = doc({ shared: { server: 's', id: 'x1', private: true, twin: 'pub' } });
    shelf.set({ books: [on({ mine: true })] });
    expect(bookOf(kept)?.id).toBe('pub');
    shelf.set({ books: [on({ mine: false })] });
    expect(bookOf(kept)).toBeUndefined();
    expect(isPrivate(kept)).toBe(true);
    shelf.set({ server: '', state: 'none', books: [] });
  });

  it('las notas para la familia van con los libros que no están en el servidor, y solo con esos', () => {
    const note = (o: Partial<Note>): Note => ({ id: 'n', doc: 'x', text: 'Bien', at: 3, open: true, ...o });
    const list = [note({}), note({ id: 'mía', open: undefined }), note({ id: 'otro', doc: 'y' })];
    const said = (d: DocMeta) => shownBy([d], { books: true, reading: true }, NOW, list);
    expect(said(doc({})).books![0].notes!.map((n) => n.id)).toEqual(['n']);
    expect(said(doc({})).reading![0].notes).toBeUndefined();
    shelf.set({ server: 's', state: 'ready', books: [{ id: 'b', title: 'Ilíada' } as SharedBook] });
    expect(said(doc({ shared: { server: 's', id: 'b' } })).books![0].notes).toBeUndefined();
    shelf.set({ server: '', state: 'none', books: [] });
  });

  it('la lista de libros no dice por dónde va cada uno', () => {
    const s = shownBy([doc({ favorite: true, finishedAt: 5, tags: ['x'] })], { books: true }, NOW);
    expect(JSON.parse(JSON.stringify(s))).toEqual({ books: [{ title: 'Ilíada', author: 'Homero', done: true, favorite: true }] });
  });
});
