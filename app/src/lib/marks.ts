import { pageAt } from './pages';
import { segmentAt, segmentBlocks } from './segment';
import type { DocContent, DocMeta, Mark, Place } from './types';

/**
 * Bookmarks: as many as wanted, put and taken away by hand. They have nothing to do with where the reading is,
 * which is kept by itself (`last`) and always offers the way back.
 */
export const marksOf = (d: Pick<DocMeta, 'marks'>): Mark[] => [...(d.marks ?? [])].sort((a, b) => a.chapter - b.chapter || a.block - b.block || a.from - b.from);

/** The one of the page where the reading is. As in a paper book, a page has one or has none. */
export function markHere(d: DocMeta, c: DocContent, p: Place): Mark | undefined {
  const page = pageAt(d, c, p.chapter, p);
  const near = marksOf(d).filter((m) => (page ? pageAt(d, c, m.chapter, m) === page : m.chapter === p.chapter && m.block === p.block));
  const far = (m: Mark) => (m.chapter === p.chapter ? Math.abs(m.block - p.block) * 1e4 + Math.abs(m.from - p.from) : 1e9);
  return near.sort((a, b) => far(a) - far(b))[0];
}

/** The sentence where it is. */
export function quoteAt(d: DocMeta, c: DocContent, p: Place): string {
  const block = c.chapters[p.chapter]?.blocks[p.block];
  if (!block) return '';
  const segs = segmentBlocks([block], d.lang);
  return segs[segmentAt(segs, { block: 0, from: p.from })]?.text ?? '';
}

/** Before, there was a single one that could also be put by hand. That one is now a bookmark like the others. */
export function upgrade(d: DocMeta & { mark?: Place & { at: number; own?: boolean } }): DocMeta {
  if (!('mark' in d)) return d;
  const { mark, ...rest } = d;
  if (!mark) return rest;
  const { own, ...place } = mark;
  return own ? { ...rest, marks: [...(d.marks ?? []), { ...place, id: `m${mark.at}` }] } : { ...rest, last: place };
}
