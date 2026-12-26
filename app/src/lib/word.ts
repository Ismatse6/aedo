import { t, uiLang } from './i18n';
import { inOrder } from './notes';
import { pageAt } from './pages';
import { deliver } from './save';
import type { DocContent, DocMeta, Note } from './types';

/** The notes of a book as a Word document, with the least that Word and the others ask for. */

const esc = (s: string) =>
  // XML does not admit most control characters, nor half of a pair.
  s
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
const para = (style: string, text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r>${text.split('\n').map((l) => `<w:t xml:space="preserve">${esc(l)}</w:t>`).join('<w:br/>')}</w:r></w:p>`;

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WINE = '7A1F3D';
const style = (id: string, name: string, ppr: string, rpr: string) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
const styles = (lang: string) => `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="23"/><w:szCs w:val="23"/><w:lang w:val="${lang}"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="160" w:line="288" w:lineRule="auto"/></w:pPr></w:style>
${style('Title', 'Title', '<w:spacing w:after="40"/>', `<w:b/><w:color w:val="${WINE}"/><w:sz w:val="44"/><w:szCs w:val="44"/>`)}
${style('Subtitle', 'Subtitle', '<w:spacing w:after="360"/>', '<w:color w:val="666666"/>')}
${style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="400" w:after="160"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="30"/><w:szCs w:val="30"/>')}
${style('Quote', 'Quote', `<w:keepNext/><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="FFC94D"/></w:pBdr><w:spacing w:before="280" w:after="100"/><w:ind w:left="284"/>`, '<w:i/><w:color w:val="555555"/>')}
</w:styles>`;

export async function wordOf(d: Pick<DocMeta, 'title' | 'author' | 'lang'>, list: { n: Note; page?: number; chapter?: string }[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const day = new Intl.DateTimeFormat(uiLang(), { dateStyle: 'long' }).format(new Date());
  const out = [para('Title', d.title), para('Subtitle', [d.author, t('notesDate', { d: day })].filter(Boolean).join(' · '))];
  let last: string | undefined;
  for (const { n, page, chapter } of list) {
    const under = n.place ? (chapter ?? '') : t('bookNotes');
    if (under !== last && under) out.push(para('Heading1', under));
    last = under;
    if (n.quote) out.push(para('Quote', `${n.quote}${page ? ` (${t('pageN', { n: page })})` : ''}`));
    out.push(...n.text.split(/\n{2,}/).map((p) => para('Normal', p)));
  }
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`);
  zip.file('word/styles.xml', styles(d.lang || uiLang()));
  zip.file('word/document.xml', `${HEAD}<w:document ${NS}><w:body>${out.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  const data = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  return new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

export async function exportNotes(d: DocMeta, c: DocContent, list: Note[]) {
  const rows = inOrder(list).map((n) => ({ n, page: n.place && pageAt(d, c, n.place.chapter, n.place), chapter: n.place && (c.chapters[n.place.chapter]?.title || undefined) }));
  await deliver(await wordOf(d, rows), t('notesFile', { t: d.title }), 'docx', t('notesSaved'));
}
