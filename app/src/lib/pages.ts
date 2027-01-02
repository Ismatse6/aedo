import type { DocContent, DocMeta, Place } from './types';

/** An e-book has no pages of its own: this is what fits in one of a printed book. */
export const PAGE = 1700;

/** The pages are those of the document itself, not worked out from its length. */
export const paged = (d: Pick<DocMeta, 'pages' | 'kind'>) => !!d.pages || d.kind === 'pdf' || d.kind === 'photo';

/** How many pages it has. Undefined for one that has not been counted, or that is too short to have pages. */
export function pagesOf(d: Pick<DocMeta, 'pages' | 'kind' | 'chars'>, c?: DocContent | null): number | undefined {
  let n = d.pages;
  if (!n && c) for (const ch of c.chapters) for (const b of ch.blocks) if (b.lines?.length) n = Math.max(n ?? 0, b.lines[b.lines.length - 1].page);
  if (!n && !paged(d)) n = Math.ceil(d.chars / PAGE);
  return n && n > 1 ? n : undefined;
}

/** The page of a sentence, or of any other place. */
export function pageAt(d: DocMeta, c: DocContent, chapter: number, s?: Omit<Place, 'chapter'>): number | undefined {
  const total = pagesOf(d, c);
  if (!total) return undefined;
  const blocks = c.chapters[chapter]?.blocks ?? [];
  // In a PDF each line knows its own. A block without lines is on the page of the one before.
  for (let i = s?.block ?? 0; i >= 0; i--) {
    const lines = blocks[i]?.lines;
    if (!lines?.length) continue;
    const line = i === (s?.block ?? 0) ? (lines.find((l) => l.to > (s?.from ?? 0)) ?? lines[lines.length - 1]) : lines[lines.length - 1];
    return Math.min(total, line.page);
  }
  let n = d.chapterOffsets[chapter] ?? 0;
  if (s) for (let i = 0; i < s.block; i++) n += blocks[i].text.length;
  // A footnote is where its paragraph is.
  const from = Math.min(s?.from ?? 0, blocks[s?.block ?? 0]?.text.length ?? 0);
  return Math.min(total, Math.floor(((n + from) / Math.max(1, d.chars)) * total) + 1);
}

/** For its card in the library, where its text is not at hand. */
export const lastPage = (d: DocMeta): number | undefined => {
  const total = pagesOf(d);
  return total && (d.finishedAt ? total : Math.min(total, d.page ?? Math.floor(d.progress * total) + 1));
};
