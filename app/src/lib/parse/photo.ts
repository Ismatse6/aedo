import type { ParsedDoc } from '../types';
import { evenOut, type PageReader } from '../scan';
import { ParseError } from './errors';
import { layoutPages, type PageItems } from './layout';
import { chaptersFromHeadings } from './pdf';

async function draw(file: Blob, side: number, quality: number): Promise<{ image: Blob; width: number; height: number }> {
  let bmp: ImageBitmap;
  try {
    // Photos carry a note saying which way is up.
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new ParseError('broken');
  }
  const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const image = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
  if (!image) throw new ParseError('broken');
  return { image, width: canvas.width, height: canvas.height };
}

/** Photos of pages, in the order they were taken, as a single document. */
export async function parsePhotos(files: File[], name: string, onProgress: (f: number) => void, scan: () => Promise<PageReader>): Promise<ParsedDoc> {
  const read = await scan();
  const pages: PageItems[] = [];
  for (const [i, f] of files.entries()) {
    const { image, width, height } = await draw(f, 2400, 0.85);
    pages.push(await read(image, i + 1, width, height));
    onProgress((i + 1) / files.length);
  }
  const blocks = layoutPages(evenOut(pages));
  if (!blocks.length) throw new ParseError('blurry');
  const head = blocks.slice(0, 6).find((b) => b.type[0] === 'h' && b.text.length < 100);
  return { title: head?.text ?? name, chapters: chaptersFromHeadings(blocks), cover: (await draw(files[0], 640, 0.8)).image };
}
