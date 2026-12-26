import { describe, expect, it } from 'vitest';
import { markHere, marksOf, quoteAt, upgrade } from '../src/lib/marks';
import type { DocContent, DocMeta } from '../src/lib/types';

const LONG = 'Había una vez un barco. '.repeat(60).trim();
const content: DocContent = { id: 'x', chapters: [0, 1, 2].map((c) => ({ title: `Canto ${c + 1}`, blocks: [{ type: 'p', text: LONG }, { type: 'p', text: `Aquí acaba el canto ${c + 1}. Y nada más.` }] })) } as unknown as DocContent;
const size = content.chapters[0].blocks.reduce((n, b) => n + b.text.length, 0);
const doc = (o: Partial<DocMeta> = {}): DocMeta => ({ id: 'x', title: 'Odisea', kind: 'epub', lang: 'es', addedAt: 1, chars: size * 3, chapterOffsets: [0, size, size * 2], position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: false, ...o });
const at = (id: string, chapter: number, block: number, from: number) => ({ id, chapter, block, from, at: 1 });

describe('marcapáginas', () => {
  it('salen en el orden del libro', () => {
    expect(marksOf(doc({ marks: [at('c', 2, 0, 0), at('b', 0, 1, 0), at('a', 0, 0, 90)] })).map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('una página tiene uno o no lo tiene', () => {
    const d = doc({ marks: [at('a', 0, 0, 0), at('c', 2, 1, 0)] });
    expect(markHere(d, content, { chapter: 0, block: 0, from: 200 })?.id).toBe('a');
    expect(markHere(d, content, { chapter: 1, block: 1, from: 0 })).toBeUndefined();
    expect(markHere(d, content, { chapter: 2, block: 1, from: 24 })?.id).toBe('c');
  });

  it('dice su frase, aunque el libro ya no tenga ese sitio', () => {
    expect(quoteAt(doc(), content, { chapter: 1, block: 1, from: 3 })).toBe('Aquí acaba el canto 2. Y nada más.');
    expect(quoteAt(doc(), content, { chapter: 9, block: 1, from: 3 })).toBe('');
  });

  it('el que se puso a mano en una versión anterior sigue ahí, y el automático es por donde se iba', () => {
    const place = { chapter: 1, block: 0, from: 5, at: 9 };
    expect(upgrade({ ...doc(), mark: { ...place, own: true } })).toEqual(doc({ marks: [{ ...place, id: 'm9' }] }));
    expect(upgrade({ ...doc(), mark: place })).toEqual(doc({ last: place }));
    expect(upgrade(doc())).toEqual(doc());
  });
});
