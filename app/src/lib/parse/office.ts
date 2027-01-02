import type { ParsedDoc } from '../types';
import { ParseError } from './errors';
import { parseHtml } from './html';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const all = (n: Document | Element, name: string) => Array.from(n.getElementsByTagNameNS('*', name));
const kids = (n: Element) => Array.from(n.children);
/** Attributes are asked for by their last name: the prefix is up to whoever wrote the file. */
const attr = (n: Element, name: string) => Array.from(n.attributes).find((a) => a.localName === name || a.name.endsWith(`:${name}`))?.value ?? '';

async function open(data: ArrayBuffer) {
  const { default: JSZip } = await import('jszip');
  try {
    const zip = await JSZip.loadAsync(data);
    return async (path: string) => {
      const s = await zip.file(path)?.async('string');
      if (!s) return;
      const dom = new DOMParser().parseFromString(s, 'application/xml');
      if (dom.getElementsByTagName('parsererror').length) throw new ParseError('broken');
      return dom;
    };
  } catch {
    throw new ParseError('broken');
  }
}

async function finish(html: string, meta: Document | undefined, name: string): Promise<ParsedDoc> {
  const doc = await parseHtml(html, name, false);
  const say = (tag: string) => (meta && all(meta, tag)[0]?.textContent?.trim()) || undefined;
  const h1 = doc.chapters[0].blocks[0];
  return { ...doc, title: h1?.type === 'h1' ? h1.text : name, author: say('initial-creator') ?? say('creator'), lang: say('language') };
}

/** Notes are written as Word has them once it is turned into a page: a small number that leads to a list at the end. */
const called = (k: number) => `<sup><a role="doc-noteref" href="#footnote-${k + 1}">${k + 1}</a></sup>`;
const noteList = (notes: string[]) => (notes.length ? `<ol>${notes.map((n, k) => `<li id="footnote-${k + 1}">${n}</li>`).join('')}</ol>` : '');

const ODT_SKIP = new Set(['annotation', 'tracked-changes', 'table-of-content', 'illustration-index', 'alphabetical-index', 'bibliography', 'sequence-decls', 'forms', 'title', 'desc', 'object', 'ruby-text']);

/** LibreOffice and OpenOffice documents. */
export async function parseOdt(data: ArrayBuffer, name: string): Promise<ParsedDoc> {
  const read = await open(data);
  const dom = await read('content.xml');
  const body = dom && all(dom, 'text').find((x) => x.parentElement?.localName === 'body');
  // A document with a password keeps its content encrypted, so its XML is not there.
  if (!dom || !body) throw new ParseError((await read('META-INF/manifest.xml').then((m) => m && all(m, 'encryption-data').length)) ? 'password' : 'broken');
  const parents = new Map(all(dom, 'style').map((s) => [attr(s, 'name'), attr(s, 'parent-style-name')]));
  const isTitle = (p: Element) => {
    const s = attr(p, 'style-name');
    return s === 'Title' || parents.get(s) === 'Title';
  };
  const notes: string[] = [];
  const walk = (n: Node): string => {
    if (n.nodeType === 3) return esc(n.nodeValue ?? '');
    if (n.nodeType !== 1) return '';
    const el = n as Element;
    const tag = el.localName;
    if (tag === 'note') {
      const k = notes.length;
      notes.push('');
      notes[k] = all(el, 'note-body').slice(0, 1).flatMap((b) => Array.from(b.childNodes, walk)).join('');
      return called(k);
    }
    if (ODT_SKIP.has(tag)) return '';
    if (tag === 's' || tag === 'tab') return ' ';
    if (tag === 'line-break') return '<br>';
    const inner = Array.from(el.childNodes, walk).join('');
    if (tag === 'h') return `<h${Math.min(+attr(el, 'outline-level') || 1, 6)}>${inner}</h${Math.min(+attr(el, 'outline-level') || 1, 6)}>`;
    if (tag === 'p') return isTitle(el) ? `<h1>${inner}</h1>` : `<p>${inner}</p>`;
    if (tag === 'list-item') return `<li>${inner.replace(/<\/?p>/g, ' ')}</li>`;
    if (tag === 'list') return `<ul>${inner}</ul>`;
    if (tag === 'table-row') return `<tr>${inner}</tr>`;
    if (tag === 'table-cell') return `<td>${inner}</td>`;
    if (tag === 'table') return `<table>${inner}</table>`;
    return inner;
  };
  return finish(walk(body) + noteList(notes), await read('meta.xml'), name);
}

/** Presentations: each slide is a chapter, and what repeats in all of them is left out. */
export async function parsePptx(data: ArrayBuffer, name: string): Promise<ParsedDoc> {
  const read = await open(data);
  const [deck, rels] = [await read('ppt/presentation.xml'), await read('ppt/_rels/presentation.xml.rels')];
  if (!deck || !rels) throw new ParseError('broken');
  const files = new Map(all(rels, 'Relationship').map((r) => [attr(r, 'Id'), attr(r, 'Target').replace(/^\/?(?:ppt\/)?/, 'ppt/')]));
  const text = (p: Element) => all(p, 'r').concat(all(p, 'fld')).length ? kids(p).map((x) => (x.localName === 'br' ? '<br>' : x.localName === 'r' || x.localName === 'fld' ? esc(all(x, 't').map((t) => t.textContent).join('')) : '')).join('') : '';
  let html = '';
  let title = '';
  for (const id of all(deck, 'sldId')) {
    // Both `id` and `r:id` end in the same name.
    const slide = await read(files.get(Array.from(id.attributes).find((a) => a.name.includes(':'))?.value ?? '') ?? '');
    if (!slide || attr(slide.documentElement, 'show') === '0') continue;
    let head = '';
    let rest = '';
    const shape = (el: Element) => {
      if (el.localName === 'Fallback') return;
      if (el.localName === 'sp') {
        const ph = all(el, 'ph')[0];
        const kind = ph ? attr(ph, 'type') || 'body' : '';
        if (/^(?:sldNum|dt|ftr|hdr)$/.test(kind)) return;
        const paras = all(el, 'p').map(text).filter((x) => x.trim());
        if (/^(?:title|ctrTitle)$/.test(kind) && !head) head = paras.join(' ').replaceAll('<br>', ' ');
        else rest += paras.map((x) => (kind === 'body' && paras.length > 1 ? `<li>${x}</li>` : `<p>${x}</p>`)).join('');
      } else if (el.localName === 'tr') rest += `<table><tr>${all(el, 'tc').map((c) => `<td>${all(c, 'p').map(text).join(' ')}</td>`).join('')}</tr></table>`;
      else kids(el).forEach(shape);
    };
    all(slide, 'spTree').forEach(shape);
    title ||= head;
    if (/[\p{L}\p{N}]/u.test(head + rest.replace(/<[^>]*>/g, ''))) html += `<h1>${head || '\u2026'}</h1>${rest}`;
  }
  const doc = await finish(html, await read('docProps/core.xml'), name);
  const plain = new DOMParser().parseFromString(title, 'text/html').body.textContent?.replace(/\s+/g, ' ').trim();
  // A slide without a title goes by its first words, and nothing is announced.
  for (const c of doc.chapters) {
    c.blocks = c.blocks.filter((b) => b.text !== '\u2026');
    const first = c.blocks[0]?.text ?? '';
    if (c.title === '\u2026') c.title = first.length > 50 ? `${first.slice(0, 48).replace(/\s+\S*$/, '')}…` : first;
  }
  return { ...doc, title: plain || name };
}

const RTF_SKIP = /^(?:fonttbl|colortbl|stylesheet|info|pict|object|header[lrf]?|footer[lrf]?|annotation|listtable|listoverridetable|rsidtbl|generator|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|fldinst|pntext|listtext|revtbl|filetbl|nonshppict|shpinst|bkmkstart|bkmkend)$/;
const RTF_CHAR: Record<string, string> = { tab: ' ', emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', line: '\u0001', cell: '\u0002', row: '\u0003', par: '\n', sect: '\n', page: '\n' };

/** Each font says in which alphabet its bytes are written. */
const RTF_CHARSET: Record<string, string> = {
  0: 'windows-1252', 128: 'shift_jis', 129: 'euc-kr', 134: 'gbk', 136: 'big5', 161: 'windows-1253', 162: 'windows-1254', 163: 'windows-1258', 177: 'windows-1255', 178: 'windows-1256', 186: 'windows-1257',
  204: 'windows-1251', 222: 'windows-874', 238: 'windows-1250',
};
const RTF_PAGE: Record<string, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh', 65001: 'utf-8' };

/** Rich text, as written by WordPad and many old programs. */
export async function parseRtf(raw: Uint8Array, name: string): Promise<ParsedDoc> {
  const src = new TextDecoder('latin1').decode(raw);
  if (!src.startsWith('{\\rtf')) throw new ParseError('broken');
  const page = /\\ansicpg(\d+)/.exec(src)?.[1] ?? '1252';
  const known = (label: string) => {
    try {
      return new TextDecoder(label).encoding;
    } catch {
      return 'windows-1252';
    }
  };
  const main = known(page === '0' ? 'windows-1252' : (RTF_PAGE[page] ?? `windows-${page}`));
  const fonts = new Map(Array.from(src.matchAll(/\\f(\d+)(?:\\(?!fcharset)[a-z]+-?\d*\s?)*\\fcharset(\d+)/g), (m) => [m[1], RTF_CHARSET[m[2]]]));
  const alphabet = (font = '') => (fonts.get(font) === 'windows-1252' ? main : (fonts.get(font) ?? main));
  const heads = new Map<string, number>();
  for (const [, n, body] of src.matchAll(/\{\\s(\d+)([^{}]*);\}/g)) {
    const h = /(?:heading|t[íi]tulo|encabezado|titre|überschrift) (\d)$/i.exec(body)?.[1];
    if (h) heads.set(n, +h - 1);
    else if (/ Title$/.test(body)) heads.set(n, 0);
  }
  const mark = (n: number) => String.fromCharCode(0x10 + Math.min(Math.max(n, 0), 5));
  let enc = alphabet(/\\deff(\d+)/.exec(src)?.[1]);
  let out = '';
  let bytes: number[] = [];
  let [skip, unicode, pending] = [false, 1, 0];
  const stack: [boolean, number, string][] = [];
  const notes: string[] = [];
  /** While a note is being read, what was before it and where it ends. */
  let note: { out: string; level: string; depth: number } | null = null;
  const flush = () => {
    if (bytes.length) out += new TextDecoder(enc).decode(new Uint8Array(bytes));
    bytes = [];
  };
  const put = (s: string) => {
    flush();
    if (!skip) out += s;
  };
  let title = '';
  let level = '';
  const re = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const [, word, num, hex, sym, brace, plain] = m;
    if (brace === '{') {
      flush();
      stack.push([skip, unicode, enc]);
    } else if (brace === '}') {
      flush();
      [skip, unicode, enc] = stack.pop() ?? [false, 1, main];
      if (note && stack.length < note.depth) {
        notes.push(out);
        ({ out, level } = note);
        out += `\u0004${notes.length}\u0005`;
        note = null;
      }
    } else if (word) {
      const w = word.toLowerCase();
      if (w === 'footnote' && !skip && !note) {
        flush();
        note = { out, level, depth: stack.length };
        out = '';
      } else if (RTF_SKIP.test(w) || w === 'footnote') {
        if (w === 'info') title = /\{\\title ([^{}\\]+)\}/.exec(src.slice(m.index, m.index + 4000))?.[1].trim() ?? '';
        flush();
        skip = true;
      } else if (w === 'pard') level = '';
      else if (w === 'outlinelevel' && !skip) level = mark(Number(num ?? 0));
      else if (w === 's' && !skip && heads.has(num ?? '')) level = mark(heads.get(num!)!);
      else if (w === 'bin') re.lastIndex += Number(num ?? 0);
      else if (w === 'f' && num) {
        flush();
        enc = alphabet(num);
      } else if (w === 'uc') unicode = Number(num ?? 1);
      else if (w === 'u') {
        put(String.fromCharCode((Number(num) + 65536) % 65536));
        pending = unicode;
      } else if (RTF_CHAR[w]) put((w === 'par' ? level : '') + RTF_CHAR[w]);
    } else if (hex) {
      if (pending) pending--;
      else if (!skip) bytes.push(parseInt(hex, 16));
    } else if (sym) {
      if (sym === '*') skip = true;
      else if (sym === '~') put('\u00a0');
      else if (sym === '_') put('-');
      else if (/[\\{}]/.test(sym)) put(sym);
    } else if (plain) {
      const s = plain.slice(pending);
      pending = Math.max(0, pending - plain.length);
      put(s);
    }
  }
  flush();
  const mend = (html: string) => html.replace(/\u0004(\d+)\u0005/g, (_, k) => called(Number(k) - 1));
  const html = out
    .split(/[\n\u0003]/)
    .map((p) => {
      // The level of a heading travels at the end of its line.
      const h = /[\x10-\x15]$/.test(p) ? p.charCodeAt(p.length - 1) - 0x0f : 0;
      return h ? `<h${h}>${esc(p.slice(0, -1))}</h${h}>` : p;
    })
    .map((p) => (p.startsWith('<h') ? p : p.includes('\u0002') ? `<table><tr><td>${p.split('\u0002').filter((c) => c.trim()).map(esc).join('</td><td>')}</td></tr></table>` : `<p>${esc(p).replaceAll('\u0001', '<br>')}</p>`))
    .join('');
  const list = noteList(notes.map((n) => n.split(/[\n\u0003]/).map((p) => `<p>${esc(p.replace(/[\x10-\x15\u0002]/g, ' ')).replaceAll('\u0001', '<br>')}</p>`).join('')));
  const doc = await parseHtml(mend(html) + list, name, false);
  const h1 = doc.chapters[0].blocks[0];
  return { ...doc, title: title && !/\\|\?{3}/.test(title) ? title : h1?.type === 'h1' ? h1.text : name };
}
