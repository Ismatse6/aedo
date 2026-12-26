import type { Block, DocKind, ParsedDoc } from '../types';
import { ParseError } from './errors';
import { chaptersFromBlocks, parseHtml } from './html';
import type { PageReader } from '../scan';

export { ParseError };

export const ACCEPT = '.pdf,.epub,.docx,.odt,.pptx,.rtf,.md,.markdown,.txt,.html,.htm,application/pdf,application/epub+zip,text/plain,text/markdown,text/html,image/*';
export const isPhoto = (f: File) => f.type.startsWith('image/') && f.type !== 'image/svg+xml';

export function kindOf(name: string, mime: string, head: Uint8Array): DocKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const sig = String.fromCharCode(...head.slice(0, 5));
  if (sig === '%PDF-' || ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (sig.startsWith('PK')) {
    if (ext === 'epub' || mime === 'application/epub+zip') return 'epub';
    if (ext === 'docx' || /wordprocessingml/.test(mime)) return 'docx';
    if (ext === 'odt' || /opendocument\.text/.test(mime)) return 'odt';
    if (ext === 'pptx' || /presentationml/.test(mime)) return 'pptx';
    return null;
  }
  if (sig === '{\\rtf') return 'rtf';
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'markdown';
  if (ext === 'html' || ext === 'htm' || mime === 'text/html') return 'html';
  if (ext === 'txt' || ext === 'text' || mime.startsWith('text/')) return 'text';
  return null;
}

export function decodeText(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Older Spanish and French text files usually come from Windows.
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/** Prose cut by a program has lines of the same length that start in lowercase, and cuts words. */
function isVerse(rows: string[]): boolean {
  if (rows.length < 3 || rows.some((l) => l.length >= 60 || /\p{L}-$/u.test(l))) return false;
  const size = rows.slice(0, -1).map((l) => l.length);
  return rows.filter((l) => /^[^\p{L}]*\p{Lu}/u.test(l)).length > rows.length / 2 || Math.min(...size) < Math.max(...size) * 0.7;
}

export function parseText(raw: string, name: string): ParsedDoc {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new ParseError('empty');
  let parts = text.split(/\n\s*\n+/);
  const lines = text.split('\n').filter((l) => l.trim());
  // Without blank lines, either each line is a paragraph or the lines are hard-wrapped.
  if (parts.length === 1 && lines.length > 1) {
    const avg = lines.reduce((s, l) => s + l.length, 0) / lines.length;
    if (avg > 100 || lines.filter((l) => /[.!?…:]["”»)]?$/.test(l.trim())).length > lines.length * 0.6) parts = lines;
  }
  const chapterRe = /^(?:cap[ií]tulo|chapter|canto|libro|book|parte|part|acto|act)\s+(?:[\divxlc]+|\p{L}+)\b.{0,60}$/iu;
  const blocks: Block[] = parts
    .map((p) => {
      const rows = p.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
      // Text cut by a program fills its lines; verse does not.
      if (isVerse(rows)) return rows.join('\n');
      return p.replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ').trim();
    })
    .filter(Boolean)
    .map((p) => ({ type: chapterRe.test(p) ? 'h1' : 'p', text: p }));
  const first = blocks[0].text;
  const title = name || (first.length <= 80 ? first : first.slice(0, 60).replace(/\s+\S*$/, '') + '…');
  return { title, chapters: chaptersFromBlocks(blocks) };
}

export async function parseMarkdown(raw: string, name: string): Promise<ParsedDoc> {
  const { marked } = await import('marked');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  const html = await marked.parse(front ? raw.slice(front[0].length) : raw);
  const doc = await parseHtml(html, name, false);
  const title = front && /^title:\s*["']?(.+?)["']?\s*$/m.exec(front[1])?.[1];
  const h1 = doc.chapters[0].blocks[0];
  return { ...doc, title: title || (h1?.type === 'h1' ? h1.text : name) };
}

async function parseDocx(data: ArrayBuffer, name: string): Promise<ParsedDoc> {
  const mod = await import('mammoth');
  const mammoth = (mod as unknown as { default?: typeof mod }).default ?? mod;
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ arrayBuffer: data }, { styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Título'] => h1:fresh"] })).value;
  } catch {
    throw new ParseError('broken');
  }
  const doc = await parseHtml(html, name, false);
  const h1 = doc.chapters[0].blocks[0];
  return { ...doc, title: h1?.type === 'h1' ? h1.text : name };
}

export async function parseFile(file: File, onProgress?: (f: number) => void, scan?: () => Promise<PageReader>): Promise<{ kind: DocKind; doc: ParsedDoc }> {
  const data = await file.arrayBuffer();
  const kind = kindOf(file.name, file.type, new Uint8Array(data.slice(0, 8)));
  const name = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim();
  if (!kind) {
    // The binary format of Office up to 2003, which also wraps the new files that have a password.
    const old = new DataView(data).byteLength > 8 && new DataView(data).getUint32(0) === 0xd0cf11e0;
    throw new ParseError(!old ? 'unsupported' : /\.(?:docx|pptx)$/i.test(file.name) ? 'password' : 'old');
  }
  switch (kind) {
    case 'pdf':
      return { kind, doc: await (await import('./pdf')).parsePdf(data, name, onProgress, scan) };
    case 'epub':
      return { kind, doc: await (await import('./epub')).parseEpub(data, name, onProgress) };
    case 'docx':
      return { kind, doc: await parseDocx(data, name) };
    case 'odt':
      return { kind, doc: await (await import('./office')).parseOdt(data, name) };
    case 'pptx':
      return { kind, doc: await (await import('./office')).parsePptx(data, name) };
    case 'rtf':
      return { kind, doc: await (await import('./office')).parseRtf(new Uint8Array(data), name) };
    case 'markdown':
      return { kind, doc: await parseMarkdown(decodeText(data), name) };
    case 'html':
      return { kind, doc: await parseHtml(decodeText(data), name, true) };
    default:
      return { kind: 'text', doc: parseText(decodeText(data), name) };
  }
}
