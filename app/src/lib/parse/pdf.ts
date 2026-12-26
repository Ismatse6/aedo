import type { Block, Chapter, Facts, ParsedDoc } from '../types';
import { ParseError } from './errors';
import { evenOut, type PageReader } from '../scan';
import { layoutPages, type PageItems, type TextItem } from './layout';

type PdfJs = typeof import('pdfjs-dist');
let lib: Promise<PdfJs> | undefined;

export function pdfjs(): Promise<PdfJs> {
  lib ??= (async () => {
    // The legacy build also runs on phones that are a few years old.
    const m = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs;
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m;
  })();
  return lib;
}

const base = () => new URL('pdfjs/', document.baseURI).href;

/** The data is handed over to the reader, and cannot be used afterwards. A copy of a large book could leave a phone without memory. */
export async function openPdf(data: ArrayBuffer, password?: string) {
  const m = await pdfjs();
  return m.getDocument({
    data: new Uint8Array(data),
    password,
    fontExtraProperties: true,
    cMapUrl: base() + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base() + 'standard_fonts/',
    wasmUrl: base() + 'wasm/',
  }).promise;
}

type Pdf = Awaited<ReturnType<typeof openPdf>>;

async function pageItems(pdf: Pdf, n: number, bold: Map<string, boolean>): Promise<PageItems> {
  const page = await pdf.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const { Util } = await pdfjs();
  // Real font names, which tell what is bold, only arrive with the drawing instructions. Fonts are
  // shared between pages, so this is only needed for the pages that bring new ones.
  const unknown = new Set(content.items.flatMap((i) => ('str' in i && i.str.trim() && !bold.has(i.fontName) ? [i.fontName] : [])));
  if (unknown.size) await page.getOperatorList().catch(() => {});
  for (const id of unknown) {
    let name = content.styles[id]?.fontFamily ?? '';
    try {
      const f = page.commonObjs.has(id) ? (page.commonObjs.get(id) as { name?: string; bold?: boolean; black?: boolean }) : null;
      name = `${f?.name ?? name} ${f?.bold || f?.black ? 'bold' : ''}`;
    } catch {
      /* the font could not be loaded: its family name will do */
    }
    bold.set(id, /bold|black|heavy|demi|-medi\b/i.test(name));
  }
  const items: TextItem[] = [];
  for (const it of content.items) {
    if (!('str' in it) || !it.str) continue;
    const m = Util.transform(vp.transform, it.transform) as number[];
    const h = Math.hypot(m[2], m[3]);
    // Skip rotated text such as the vertical arXiv stamp or watermarks.
    if (Math.abs(m[1]) > Math.abs(m[0]) * 0.2) continue;
    items.push({ str: it.str, x: m[4], y: m[5] - h, w: it.width, h, bold: bold.get(it.fontName) });
  }
  page.cleanup();
  return { page: n, width: vp.width, height: vp.height, items };
}

interface Mark {
  title: string;
  page: number;
  /** Distance from the top of the page, when the outline is that precise. */
  y?: number;
}

async function outline(pdf: Pdf): Promise<Mark[]> {
  try {
    const top = await pdf.getOutline();
    if (!top?.length) return [];
    // Some books wrap every chapter in a single root entry.
    const nodes = top.length === 1 && top[0].items?.length > 1 ? top[0].items : top;
    const marks: Mark[] = [];
    for (const n of nodes) {
      const dest = typeof n.dest === 'string' ? await pdf.getDestination(n.dest) : n.dest;
      const ref = dest?.[0];
      if (ref == null) continue;
      const page = typeof ref === 'number' ? ref + 1 : (await pdf.getPageIndex(ref)) + 1;
      const how = (dest?.[1] as { name?: string } | undefined)?.name;
      const up = how === 'XYZ' ? dest?.[3] : how === 'FitH' || how === 'FitBH' ? dest?.[2] : null;
      const y = typeof up === 'number' ? (await pdf.getPage(page)).getViewport({ scale: 1 }).convertToViewportPoint(0, up)[1] : undefined;
      marks.push({ title: n.title.replace(/\s+/g, ' ').trim(), page, y });
    }
    return marks.sort((a, b) => a.page - b.page || (a.y ?? 0) - (b.y ?? 0));
  } catch {
    return [];
  }
}

/** For comparing a heading with its entry in the outline, where one of them may lack the number. */
const squash = (s: string) => s.replace(/^\s*(?:\d+(?:\.\d+)*|[IVXLC]+)[.):]?\s+(?=\S)/, '').toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');

export function chaptersFromMarks(blocks: Block[], marks: Mark[]): Chapter[] {
  const starts: { title: string; at: number }[] = [];
  let min = 0;
  for (const m of marks) {
    const first = blocks.findIndex((b, i) => i >= min && (b.lines?.[0]?.page ?? 0) >= m.page);
    if (first < 0) continue;
    const want = squash(m.title);
    let at = -1;
    let below = -1;
    for (let i = first; i < blocks.length && (blocks[i].lines?.[0]?.page ?? 0) === m.page; i++) {
      const t = squash(blocks[i].text);
      if (want.length > 2 && (t.startsWith(want) || (t.length > 6 && want.startsWith(t)) || (t.length > 3 && blocks[i].type[0] === 'h' && want.includes(t)))) {
        at = i;
        break;
      }
      if (below < 0 && m.y !== undefined && (blocks[i].lines?.[0]?.y ?? 0) >= m.y - 4) below = i;
    }
    if (at < 0) at = below < 0 ? first : below;
    if (starts.length && starts[starts.length - 1].at === at) continue;
    starts.push({ title: m.title, at });
    min = at + 1;
  }
  if (!starts.length) return [];
  if (starts[0].at > 0) starts.unshift({ title: '', at: 0 });
  return starts.map((s, i) => ({ title: s.title, blocks: blocks.slice(s.at, starts[i + 1]?.at ?? blocks.length) })).filter((c) => c.blocks.length);
}

/** "TÍTULO I" says little in a list: the line below has its name. */
function fullTitle(blocks: Block[], at: number): string {
  const text = blocks[at].text;
  const next = blocks[at + 1];
  return text.split(' ').length <= 2 && next?.type[0] === 'h' && next.type !== 'h1' && next.text.length < 90 ? `${text}. ${next.text}` : text;
}

/** Without an outline, the large headings mark the chapters. */
export function chaptersFromHeadings(blocks: Block[]): Chapter[] {
  for (const level of ['h1', 'h2'] as const) {
    const heads = blocks.map((b, i) => (b.type === level && b.text.length < 90 ? i : -1)).filter((i) => i >= 0);
    // The first one is usually the title of the document itself.
    if (heads.length < 3 || blocks.length / heads.length < 4) continue;
    const starts = heads[0] === 0 ? heads : [0, ...heads];
    return starts
      .map((at, i) => ({ title: heads.includes(at) ? fullTitle(blocks, at) : '', blocks: blocks.slice(at, starts[i + 1] ?? blocks.length) }))
      .filter((c) => c.blocks.length);
  }
  // Papers and reports: small headings, but numbered.
  const numbered = blocks.flatMap((b, i) => (b.type[0] === 'h' && b.text.length < 90 && /^(?:\d{1,2}|[IVX]{1,5})[.)]?\s+\p{Lu}/u.test(b.text) ? [i] : []));
  if (numbered.length >= 3 && blocks.length / numbered.length >= 3) {
    const last = numbered[numbered.length - 1];
    const refs = blocks.findIndex((b, i) => i > last && b.type[0] === 'h' && /^(?:references|bibliography|referencias|bibliograf[ií]a)$/i.test(b.text));
    const starts = [...(numbered[0] ? [0] : []), ...numbered, ...(refs > 0 ? [refs] : [])];
    return starts.map((at, i) => ({ title: at === 0 && numbered[0] ? '' : blocks[at].text, blocks: blocks.slice(at, starts[i + 1]) }));
  }
  return [{ title: '', blocks }];
}

/** Title, author and dates written in the file. Many programs fill them with nonsense. */
async function credits(pdf: Pdf) {
  const info = (await pdf.getMetadata().catch(() => null))?.info as { Title?: string; Author?: string; Language?: string; CreationDate?: string; Subject?: string; Keywords?: string } | undefined;
  const title = info?.Title?.replace(/\s+/g, ' ').trim();
  const useful = title && title.length > 3 && !/\.(?:docx?|indd|tex|dvi|qxd|pdf|pptx?)$|^(?:microsoft word|untitled|sin t[ií]tulo)/i.test(title);
  const author = info?.Author?.replace(/\s+/g, ' ').trim() || undefined;
  const made = Number(/^D:(\d{4})/.exec(info?.CreationDate ?? '')?.[1]) || undefined;
  return {
    title: useful ? title : undefined,
    // Some programs sign with their own web address, others with an internal code.
    author: author && /^https?:|^\S*[:\\_@]\S*$|^(?:user|usuario|admin\w*|unknown|desconocido|owner|calibre.*)$/i.test(author) ? undefined : author,
    lang: info?.Language || undefined,
    facts: { made: made && made > 1985 ? made : undefined, subjects: [info?.Subject, info?.Keywords].flatMap((s) => s?.split(/[,;]/) ?? []).map((s) => s.trim()).filter(Boolean) },
  };
}

export interface Peek {
  title?: string;
  author?: string;
  lang?: string;
  front: string;
  facts: Facts;
  cover?: Blob;
  /** Its pages are pictures. */
  scan?: boolean;
}

/** A quick look at the first pages, to tell what a file is without reading it whole. */
export async function peekPdf(data: ArrayBuffer): Promise<Peek> {
  const pdf = await openPdf(data);
  try {
    let front = '';
    let landscape = 0;
    const n = Math.min(6, pdf.numPages);
    for (let i = 1; i <= n; i++) {
      const page = await pdf.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      if (width > height * 1.1) landscape++;
      for (const it of (await page.getTextContent()).items) if ('str' in it) front += it.str + (it.hasEOL ? '\n' : '');
      front += '\n';
      page.cleanup();
    }
    const { facts, ...about } = await credits(pdf);
    return { ...about, front, facts: { ...facts, pages: pdf.numPages, landscape: landscape > n / 2 }, cover: await renderCover(pdf, 300), scan: front.replace(/\s/g, '').length < 20 * n };
  } finally {
    void pdf.loadingTask.destroy();
  }
}

async function renderCover(pdf: Pdf, width = 420): Promise<Blob | undefined> {
  try {
    const page = await pdf.getPage(1);
    const v1 = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / v1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(Math.min(viewport.height, viewport.width * 1.6));
    // With the screen off nothing is painted, and it would wait for ever. Print does not depend on the screen.
    await page.render({ canvas, viewport, background: '#fff', intent: document.hidden ? 'print' : 'display' }).promise;
    return await new Promise((r) => canvas.toBlob((b) => r(b ?? undefined), 'image/jpeg', 0.82));
  } catch {
    return undefined;
  }
}

/** The page as an image, large enough to read its small print. */
async function pageImage(pdf: Pdf, n: number): Promise<{ image: Blob; width: number; height: number }> {
  const page = await pdf.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(1500 / vp.width, 2200 / vp.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  const image = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  page.cleanup();
  canvas.width = 0;
  if (!image) throw new ParseError('broken');
  return { image, width: vp.width, height: vp.height };
}

async function readScan(pdf: Pdf, read: PageReader, onProgress?: (f: number) => void): Promise<PageItems[]> {
  const pages: PageItems[] = [];
  let next = pageImage(pdf, 1);
  for (let n = 1; n <= pdf.numPages; n++) {
    const { image, width, height } = await next;
    // The next page is drawn while the server reads this one.
    if (n < pdf.numPages) {
      next = pageImage(pdf, n + 1);
      next.catch(() => {});
    }
    pages.push(await read(image, n, width, height));
    onProgress?.(n / pdf.numPages);
  }
  return evenOut(pages);
}

export async function parsePdf(data: ArrayBuffer, name: string, onProgress?: (f: number) => void, scan?: () => Promise<PageReader>): Promise<ParsedDoc> {
  let pdf: Pdf;
  try {
    pdf = await openPdf(data);
  } catch (e) {
    throw new ParseError((e as Error).name === 'PasswordException' ? 'password' : 'broken');
  }
  try {
    const pages: PageItems[] = [];
    const bold = new Map<string, boolean>();
    for (let n = 1; n <= pdf.numPages; n++) {
      pages.push(await pageItems(pdf, n, bold));
      onProgress?.(n / pdf.numPages);
    }
    let blocks = layoutPages(pages);
    const few = () => {
      const chars = blocks.reduce((s, b) => s + b.text.length, 0);
      return chars < 20 || chars / pdf.numPages < 12;
    };
    if (few()) {
      if (!scan) throw new ParseError('scanned');
      blocks = layoutPages(await readScan(pdf, await scan(), onProgress));
      if (few()) throw new ParseError('empty');
    }

    let chapters = chaptersFromMarks(blocks, await outline(pdf));
    // An outline with a single entry is no help in a long document.
    if (chapters.length < 2 || (chapters.length < 4 && blocks.length > 150)) {
      const other = chaptersFromHeadings(blocks);
      if (chapters.length < 2 || other.length > chapters.length) chapters = other;
    }

    const about = await credits(pdf);
    // The title is the largest text at the start of the document.
    const heads = blocks.slice(0, 12).filter((b) => b.type[0] === 'h' && b.lines?.[0]?.page === 1 && b.text.length > 3 && b.text.length < 160);
    const size = (b: Block) => b.lines?.[0]?.h ?? 0;
    const biggest = heads.reduce<Block | undefined>((a, b) => (a && size(a) >= size(b) ? a : b), undefined);
    return {
      title: about.title || biggest?.text || name,
      named: !about.title && !biggest,
      author: about.author,
      lang: about.lang,
      facts: { ...about.facts, pages: pdf.numPages, landscape: pages.filter((p) => p.width > p.height * 1.1).length > pages.length / 2 },
      chapters,
      cover: await renderCover(pdf),
    };
  } finally {
    void pdf.loadingTask.destroy();
  }
}
