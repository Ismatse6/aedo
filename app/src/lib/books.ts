import type { DocForm, DocKind, DocMeta, Facts, ParsedDoc } from './types';

/** What a document says about itself: whether it is a book, who published it, when, and what it is about. */

export const GENRES = [
  'novel', 'scifi', 'fantasy', 'mystery', 'thriller', 'horror', 'romance', 'historical', 'adventure', 'stories', 'poetry', 'drama', 'children', 'comics', 'humour',
  'biography', 'history', 'philosophy', 'religion', 'psychology', 'selfhelp', 'business', 'society', 'science', 'maths', 'computing', 'health', 'nature', 'art', 'music', 'cooking', 'travel', 'education', 'law', 'reference',
] as const;
export type Genre = (typeof GENRES)[number];

/** Library subjects come in several languages and with their own jargon. The most specific ones go first. */
const SUBJECTS: [Genre, RegExp][] = [
  ['scifi', /science[- ]fiction|sci-?fi|ciencia[- ]ficci|space opera|cyberpunk|dystopia|distop|time travel|extraterrestrial|robots?, fiction/],
  ['fantasy', /fantasy|fantas[ií]a|fantástic|magic, fiction|wizards|dragons|fairy|fairies/],
  ['mystery', /myster|misterio|detective|policiac|crime|murder|whodunit|novela negra/],
  ['thriller', /thriller|suspens|espionage|spy |spies|espionaje/],
  ['horror', /horror|terror|ghost|vampire|gothic|gótic|fantasma/],
  ['romance', /romance(?! lang| lit)|love stor|love, fiction|rom[aá]ntic|novela rosa|man-woman relationships/],
  ['historical', /historical fiction|fiction, historical|novela hist[oó]rica/],
  ['adventure', /adventure|aventura|sea stories|voyages, fiction|pirates/],
  ['stories', /short stor|cuentos|relatos/],
  ['poetry', /poetry|poems|poes[ií]a|poemas|verse|epic lit|épica|epopeya/],
  ['drama', /drama|theat|teatro|plays|traged|comed(?:y|ies)|comedia/],
  ['comics', /comics?\b|graphic novel|manga|cómic|novela gráfica/],
  ['children', /juvenile|children|infantil|picture book|young adult|juvenil/],
  ['humour', /humou?r|satire|sátira|wit and|parod/],
  ['biography', /biograph|biograf|memoir|memorias|autobio|diaries|correspondence/],
  ['philosophy', /philosoph|filosof|ethics|ética|metaphys|metaf[ií]s|stoic|existentialis/],
  ['religion', /religio|christian|bible|biblia|theolog|teolog|islam|buddhis|spiritual|espiritual|church|juda/],
  ['psychology', /psycholog|psicolog|psychoanaly|cognition|emotions/],
  ['selfhelp', /self[- ]help|autoayuda|self-actualiz|success|habits|happiness|personal growth|conduct of life/],
  ['business', /business|econom|finance|finanz|management|marketing|investment|invers|entrepreneur|capitalism|negocios/],
  ['law', /\blaw\b|derecho|legislation|legislaci|jurisprud|constitution/],
  ['society', /politic|sociolog|social (?:science|condition|aspect|problem)|gender|feminis|anthropolog|antropolog|government|race relations/],
  ['maths', /mathemat|matem[aá]tic|algebra|calculus|c[aá]lculo|geometr|statistic|estad[ií]stic|probabilit/],
  ['computing', /comput|programming|programaci|software|internet|algorithm|algoritm|artificial intelligence|inteligencia artificial|machine learning|data processing/],
  ['science', /physics|f[ií]sica\b|chemis|qu[ií]mica|biolog|astronom|evolution|genetic|scien(?:ce|tific)(?!.{0,2}fiction)|ciencias?\b(?! ficci)|cosmolog|neuroscien/],
  ['health', /health|salud|medicin|medical|nutrition|nutrici|diet|exercise|fitness/],
  ['cooking', /cook|cocina|recipes|recetas|gastronom|food/],
  ['nature', /nature|naturaleza|animals?\b|birds|plants|garden|jard[ií]n|environment|ecolog/],
  ['music', /\bmusic|música/],
  ['art', /\barts?\b|\barte\b|painting|pintura|architect|arquitect|photograph|fotograf|design|cinema|motion pictures/],
  ['travel', /travel|viajes|description and travel|guidebook/],
  ['education', /textbook|education|educaci|teaching|study and teaching|language study|libro de texto/],
  ['reference', /dictionar|diccionario|encyclop|enciclop|handbook|manuals?\b|reference/],
  ['history', /histor|world war|guerra|civili[sz]ation|ancient|medieval|revolution/],
  ['novel', /fiction|novel|ficci[oó]n|novela|roman\b|romans\b/],
];

const FICTION = new Set<Genre>(['scifi', 'fantasy', 'mystery', 'thriller', 'horror', 'romance', 'historical', 'adventure']);

/** Up to three genres from a list of subjects, the most repeated first. */
export function genresFrom(subjects: string[]): Genre[] {
  const score = new Map<Genre, number>();
  let fiction = 0;
  subjects.slice(0, 80).forEach((raw, i) => {
    const s = raw.toLowerCase();
    if (/^(?:nyt|award|series|collection):|in library|reading level|protected daisy|accessible book|large type|translations into/.test(s)) return;
    const isFiction = /(?<!non-?)fiction|novel|ficci|novela/.test(s);
    if (isFiction) fiction++;
    // What a catalogue names first describes the work better.
    const weight = i < 12 ? 1.5 : 1;
    for (const [g, re] of SUBJECTS) {
      if (!re.test(s)) continue;
      // "Whales, fiction" is not a book about animals.
      if (isFiction && !FICTION.has(g) && !['novel', 'stories', 'children', 'humour'].includes(g)) continue;
      score.set(g, (score.get(g) ?? 0) + weight);
      break;
    }
  });
  const all = [...score].sort((a, b) => b[1] - a[1]);
  const top = all[0]?.[1] ?? 0;
  const literary = fiction >= 2 && (score.get('novel') ?? 0) >= 2;
  const out = all
    // One stray mention among many does not make a genre.
    .filter(([g, n]) => g !== 'novel' && n >= Math.max(1, top * 0.22))
    .map(([g]) => g)
    // The critics of a novel fill its catalogue entry with history and biography.
    .filter((g) => !literary || !['history', 'biography', 'education', 'reference', 'society', 'art', 'psychology', 'science', 'philosophy', 'religion'].includes(g))
    .slice(0, 3);
  if (score.has('novel') && !out.some((g) => ['poetry', 'drama', 'stories', 'comics'].includes(g)) && (literary || !out.length)) out.splice(Math.min(out.length, 2), 1, 'novel');
  return out;
}

/** The ISBN, only when its check digit is right. */
export function findIsbn(text: string): string | undefined {
  for (const m of text.matchAll(/ISBN(?:[- ]?1[03])?[^\dXx]{0,12}((?:97[89][-‐–\s]?)?\d(?:[-‐–\s]?\d){8}[-‐–\s]?[\dXx])/gi)) {
    const d = m[1].replace(/[^\dXx]/g, '').toUpperCase();
    if (d.length === 13 && [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10 === 0) return d;
    if (d.length === 10 && [...d].reduce((s, c, i) => s + (c === 'X' ? 10 : Number(c)) * (10 - i), 0) % 11 === 0) return d;
  }
  return undefined;
}

const now = () => new Date().getFullYear();
const plausible = (y: number) => y >= 1450 && y <= now() + 1;

export function findYear(text: string): number | undefined {
  const first = /(?:first (?:published|edition|printing)|originally published|published in|primera edici[oó]n|1\.?ª edici[oó]n|publicad[oa] (?:por primera vez )?en|erstausgabe|première édition)[^\n]{0,45}?\b(1[4-9]\d\d|20\d\d)\b/i.exec(text)?.[1];
  if (first && plausible(Number(first))) return Number(first);
  const rights = [...text.matchAll(/(?:©|\(c\)|copyright)[^\n]{0,60}?\b(1[7-9]\d\d|20\d\d)\b/gi)].map((m) => Number(m[1])).filter(plausible);
  return rights.length ? Math.min(...rights) : undefined;
}

export function findPublisher(text: string): string | undefined {
  const m = /(?:published (?:in [^\n]{4,30} )?by|publicado por|editado por|edita:)\s+((?:the )?\p{Lu}[\p{L}&'’ -]{2,48})/iu.exec(text)?.[1] ?? /\b((?:Editorial|Ediciones|Éditions) \p{Lu}[\p{L}&'’-]+(?: \p{Lu}[\p{L}&'’-]+)?)/u.exec(text)?.[1];
  return m?.replace(/\s+(?:in|en|at|and|y|under|for)\b.*$/, '').trim();
}

/** Names such as "Frank Herbert - Dune (1965) [z-lib.org].pdf" tell more than many files do inside. */
export function fromFileName(name: string): { title: string; author?: string; year?: number }[] {
  let s = name
    .replace(/\.(?:pdf|epub|docx?|txt|odt|rtf|md)$/i, '')
    .replace(/[([{][^()[\]{}]*(?:z-?lib|libgen|epub|pdf|ocr|anna.?s archive|retail|scan)[^()[\]{}]*[)\]}]/gi, ' ')
    .replace(/_/g, ' ');
  if (!/\s/.test(s) && /[.-]\w+[.-]/.test(s)) s = s.replace(/[.-]/g, ' ');
  const year = Number(/\b(1[5-9]\d\d|20[0-3]\d)\b/.exec(s)?.[1]) || undefined;
  const tidy = (x: string) => x.replace(/[([]\s*(?:1[5-9]|20)\d\d\s*[)\]]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.–-]+|[\s,–-]+$/g, '');
  const by = /^(.{2,}?)\s+(?:by|por|de)\s+(\p{Lu}[\p{L}.'’-]+(?:\s+\p{Lu}[\p{L}.'’-]+){1,3})$/u.exec(tidy(s));
  const parens = /^(.{2,}?)\s*\(([^()\d]{5,60})\)\s*$/.exec(tidy(s));
  const parts = s.split(/\s+[-–—]{1,2}\s+/).map(tidy).filter((x) => x.length > 1 && !/^[\da-f]{16,}$/i.test(x) && !/^\d+$/.test(x));
  const out: { title: string; author?: string; year?: number }[] = [];
  if (parts.length >= 2) out.push({ title: parts[1], author: parts[0], year }, { title: parts[0], author: parts[1], year });
  if (parens) out.push({ title: parens[1], author: parens[2], year });
  if (by) out.push({ title: by[1], author: by[2], year });
  out.push({ title: tidy(s), year });
  return out;
}

export interface Clues {
  kind: DocKind;
  title: string;
  author?: string;
  chars: number;
  /** The first pages, and the last ones. */
  front: string;
  end?: string;
  headings?: string[];
  facts?: Facts;
}

/** Whether something is a book, a paper, a web article or any other document. */
export function classify(c: Clues): DocForm {
  if (c.kind === 'web' || c.kind === 'html') return 'article';
  if (c.kind === 'photo' || c.kind === 'pptx') return 'document';
  const { front, facts = {} } = c;
  const head = front.slice(0, 5000);
  const isbn = facts.isbn ?? findIsbn(front) ?? findIsbn(c.end ?? '');
  const heads = c.headings ?? [];

  let paper = 0;
  if (/^\s*(?:abstract|resumen|summary|r[eé]sum[eé])\b/im.test(head)) paper += 2;
  if (/\bdoi[:.]|doi\.org\/|arxiv|\bissn\b|preprint|proceedings of|corresponding author|autor de correspondencia/i.test(head)) paper += 2;
  if (heads.some((h) => /^(?:\d+\.?\s*)?(?:references|bibliography|referencias|bibliograf[ií]a|related work|methods|métodos|conclusions?|conclusiones)$/i.test(h.trim()))) paper += 1;
  if (/key ?words|palabras clave/i.test(head)) paper += 1;
  if (/@[\w.-]+\.\w+/.test(head)) paper += 1;

  let book = 0;
  if (c.kind === 'epub') book += 3;
  if (isbn) book += 3;
  if (/all rights reserved|todos los derechos reservados|dep[oó]sito legal|project gutenberg|no part of this (?:book|publication)|library of congress|printed in|impreso en|cover design|diseño de (?:la )?(?:cubierta|portada)|traducci[oó]n de|translated by/i.test(front)) book += 2;
  if (/primera edici[oó]n|first (?:edition|published)|t[ií]tulo original/i.test(front)) book += 1;
  if (heads.filter((h) => /^(?:cap[ií]tulo|chapter|canto|parte|part|pr[oó]logo|prologue|ep[ií]logo|epilogue|acto|act|chapitre|kapitel|libro|book)\b/i.test(h.trim())).length >= 3) book += 2;
  if (c.chars > 150000 || (facts.pages ?? 0) > 120) book += 1;
  if (c.author) book += 0.5;
  // Laws, reports, forms, slides and minutes can also be long.
  let other = 0;
  if (/bolet[ií]n oficial|official journal|diario oficial|reglamento \((?:ue|ce)\)|regulation \(e[uc]\)|art[ií]culo 1\b|form \d{3,4}|internal revenue|factura|invoice|contrato|agreement between|acta de|technical report|special publication|working group|informe (?:de|del|anual)|annual report|user (?:guide|manual)|manual de (?:usuario|instrucciones)/i.test(head)) other += 2;
  if (facts.landscape) other += 3;
  if (c.chars < 40000 && c.kind !== 'epub') other += 2;

  if (paper >= 3 && c.kind !== 'epub' && !isbn && c.chars < 400000) return 'paper';
  return book - other >= 2 ? 'book' : 'document';
}

/** Everything that can be known without asking anybody. */
export function describe(doc: ParsedDoc, kind: DocKind, chars: number): Pick<DocMeta, 'form' | 'year' | 'publisher' | 'isbn' | 'genres' | 'pages'> {
  const blocks = doc.chapters.flatMap((c) => c.blocks);
  let front = '';
  for (let i = 0; i < blocks.length && front.length < 14000; i++) front += blocks[i].text + '\n';
  let end = '';
  for (let i = blocks.length - 1; i >= 0 && end.length < 3000; i--) end = blocks[i].text + '\n' + end;
  const headings = blocks.filter((b) => b.type[0] === 'h').map((b) => b.text).concat(doc.chapters.map((c) => c.title));
  return describeClues({ kind, title: doc.title, author: doc.author, chars, front, end, headings, facts: doc.facts });
}

export function describeClues(c: Clues): Pick<DocMeta, 'form' | 'year' | 'publisher' | 'isbn' | 'genres' | 'pages'> {
  const form = classify(c);
  const f = c.facts ?? {};
  const book = form === 'book';
  // Only the first pages of a book speak of its own edition; a report also quotes those of others.
  const credits = book ? c.front.slice(0, 9000) : '';
  return {
    form,
    pages: f.pages,
    isbn: book ? (f.isbn ?? findIsbn(credits) ?? findIsbn(c.end ?? '')) : undefined,
    year: book ? (f.year ?? findYear(credits)) : (f.year ?? f.made),
    publisher: book ? (f.publisher ?? findPublisher(credits))?.slice(0, 80) : undefined,
    genres: book && f.subjects?.length ? genresFrom(f.subjects) : undefined,
  };
}
