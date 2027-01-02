export type DocKind = 'pdf' | 'epub' | 'docx' | 'odt' | 'pptx' | 'rtf' | 'markdown' | 'text' | 'web' | 'html' | 'photo';

export type DocForm = 'book' | 'paper' | 'article' | 'document';

/** A line of a PDF page, in page units with the origin at the top left. */
export interface PdfLine {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Character range of this line inside its block text. */
  from: number;
  to: number;
}

export type BlockType = 'h1' | 'h2' | 'h3' | 'p' | 'quote' | 'li' | 'code';

export interface Block {
  type: BlockType;
  text: string;
  lines?: PdfLine[];
  /** In a translation: how long the original is, and whether this is still it. */
  was?: number;
  raw?: boolean;
  /** With the voices of the characters: what is said by someone and what is told, in order. */
  talk?: Talk[];
  /** Its footnotes, in the order of their calls. They are apart from the text, which is the same with them and without them. */
  foot?: Foot[];
  /** It is the text of notes that are also next to their calls, as at the end of many books. */
  apart?: boolean;
  /** As the person wants it read, it is seen but not heard. */
  mute?: boolean;
  /** The numbers that call its notes: also seen and not heard. */
  calls?: [number, number][];
}

/** A footnote. */
export interface Foot {
  /** Where its call is in the paragraph. */
  at: number;
  text: string;
  lines?: PdfLine[];
  /** How many characters just before `at` are its number, when it was left in the text. */
  mark?: number;
  /** In a translation: it is still in its own language. */
  raw?: boolean;
  /** Which one it is of those of the paragraph, when some are left out. */
  nth?: number;
  /** It is read after the sentence of its call, and not after the paragraph. */
  soon?: boolean;
}

export type FootMode = 'off' | 'other' | 'same';
/** What to do with the footnotes and the bibliography of a document. */
export interface Feet {
  /** Not read, read by another voice, or by the same one after saying what it is. */
  mode: FootMode;
  when: 'block' | 'sentence';
  /** Leave out those that only say where something comes from. */
  cites: boolean;
  /** Leave out the list of references. */
  refs: boolean;
  /** The voice chosen for the notes in this language. */
  voice?: string;
}

/** A piece of a paragraph. Without `turn`, the narrator says it. */
export interface Talk {
  from: number;
  to: number;
  /** The speech within the paragraph: a remark of the narrator may cut it in two. */
  turn?: number;
  /** Who says it, once it is known, and whether that is clear. */
  who?: number;
  sure?: boolean;
}

/** Someone in a novel who speaks. */
export interface Character {
  id: number;
  name: string;
  others: string[];
  gender: 'f' | 'm';
  /** Child, young, adult or old. */
  age: number;
  /** Who they are, in a sentence. */
  about: string;
}

/** Who says each thing in a document, in one of its languages, and with what voice. */
export interface Cast {
  key: string;
  doc: string;
  /** When it was asked for. */
  at: number;
  people: Character[];
  /** The character who tells the story, if any. */
  narrator: number | null;
  /** By chapter and paragraph, who says each speech and whether it is clear (1) or not (0). */
  who: Record<number, Record<number, [number, number][]>>;
  /** What the person corrected, by `chapter:block:turn`. It outweighs the above. */
  fixed: Record<string, number>;
  /** The voice of each one in each engine, by their number. `own`: the person chose it. */
  voices: Record<string, Record<string, { id: string; own?: boolean }>>;
  /** It is read with these voices. */
  on: boolean;
  /** It will be when all of it is known: until then, what was downloaded goes on being of use. */
  later?: boolean;
  /** All of it has been analysed. If not, the person may have stopped it. */
  done?: boolean;
  paused?: boolean;
  /** What to do if its model does not fit in the graphics card. */
  how?: How;
  /** It is being analysed from the beginning, and what is here is from before. */
  renew?: boolean;
}

export interface Chapter {
  title: string;
  blocks: Block[];
}

export interface DocContent {
  id: string;
  chapters: Chapter[];
  /** While it is read with the voices of its characters. */
  cast?: Cast;
  /** How its footnotes are read, when it has any. */
  feet?: Feet;
}

export interface Position {
  chapter: number;
  segment: number;
}

/** A place in the text. Sentences are divided in another way when the language changes; this stays. */
export interface Place {
  chapter: number;
  block: number;
  /** Characters from the beginning of the block. */
  from: number;
  /** The translation it was counted in, and how far into the block it is, from 0 to 1. Without them, the original. */
  lang?: string;
  part?: number;
  /** In a footnote: where the text goes on after it, in case the notes are no longer read. */
  after?: number;
}

/** Where the reading was left, and when. */
export interface Stop extends Place {
  at: number;
  /** From before this was noted down: it is only known when the document was last opened. */
  old?: boolean;
}

/** A bookmark. Only the person puts it and takes it away. */
export interface Mark extends Place {
  id: string;
  at: number;
}

export interface Stretch extends Place {
  /** The block where it ends, and up to what character of it. */
  last: number;
  to: number;
  partTo?: number;
}

export interface Note {
  id: string;
  doc: string;
  text: string;
  at: number;
  /** When it was last changed. */
  edited?: number;
  /** What it was written on. A note without it is about the whole book. */
  place?: Stretch;
  quote?: string;
  /** Those who use the server can read it too. */
  open?: boolean;
  /** When that was last chosen, one way or the other. */
  shown?: number;
  /** When the text it was corrected over was from, until the other devices know about it. */
  base?: number;
  /** And those of the texts there were in between, which nobody else has seen. */
  trail?: number[];
}

/** What someone else has written about a book of the server. */
export interface TheirNote extends Omit<Note, 'doc' | 'open' | 'shown' | 'base' | 'trail'> {
  by: string;
  /** The person of the family, when the server is one. */
  who?: string;
}

/** Who uses a server: its administrator and people they trust, a family, or people who do not know each other. */
export type Use = 'personal' | 'family' | 'anonymous';

export interface Person {
  id: string;
  name: string;
  /** One of the colours of the style sheet. */
  color: number;
}
export type Sort = 'recent' | 'title' | 'author' | 'year';
export type Group = 'none' | 'author' | 'genre' | 'form' | 'decade' | 'status' | 'tag' | 'lang';
export type Layout = 'covers' | 'small' | 'list';
/** How a library looks: what its shelves are, how the books of each one are sorted, and what is seen of each book. */
export interface LibraryView {
  group: Group;
  sort: Sort;
  layout: Layout;
}

export type Shown = 'reading' | 'books';
export interface Relative extends Person {
  devices: number;
  shows: Shown[];
  /** Administers the server. Older servers do not say. */
  admin?: boolean;
}
/** What someone shows of a book: nothing else leaves their device. */
export interface ShownBook {
  title: string;
  author?: string;
  /** In percent. Only in what they are reading. */
  progress?: number;
  at?: number;
  done?: boolean;
  favorite?: boolean;
  /** The same one on the server. */
  book?: string;
  /** Mine that the family may read, when the book is not there to carry them. */
  notes?: Omit<Note, 'doc' | 'open'>[];
}
export interface Profile extends Relative {
  reading?: ShownBook[];
  books?: ShownBook[];
  /** Without `book`, it is one that is not on the server. */
  notes: { book?: string; title: string; notes: Omit<Note, 'doc' | 'open'>[] }[];
}

export interface DocMeta {
  id: string;
  title: string;
  author?: string;
  kind: DocKind;
  lang: string;
  addedAt: number;
  openedAt?: number;
  finishedAt?: number;
  chars: number;
  /** Characters before each chapter, used to work out global progress. */
  chapterOffsets: number[];
  position: Position;
  /** Where the voice was before looking at another part of the book. It goes with the reading, by itself. */
  last?: Place & { at: number };
  marks?: Mark[];
  progress: number;
  source?: string;
  hasOriginal: boolean;
  /** Voice chosen for this document only. */
  voice?: VoiceRef;
  /** Where the reading is, when its sentences may change: in a translation, and with the voices of its characters. */
  spot?: Place;
  /** Seconds of that sentence already heard, when the voice stopped in the middle of it. */
  within?: number;
  /** The same, by its place in the text, with the moment when the reading got there. */
  stop?: Stop;
  /** The name of its text, by which another device of the person knows that it is the same book. */
  print?: string;
  /** How many paragraphs each of its chapters has: the same text may be divided in another way elsewhere. */
  parts?: number[];
  /** Bookmarks and notes that were taken away, and when, so that another device does not bring them back. */
  gone?: Record<string, number>;
  /** Of each of those notes, when the texts that were known here were from: another one does not go with them. */
  wiped?: Record<string, number[]>;
  /** Another device went on reading: which one, and where this one was. It is said when the document is opened. */
  came?: { by: string; back: Place };
  /** Its translation: into what language, whether it is the one shown, and the voice chosen for it. */
  tongue?: { to: string; on: boolean; voice?: VoiceRef; /** All of it was asked for, and not only what is read. */ whole?: boolean; /** What to do if its model does not fit in the graphics card. */ how?: How };
  form?: DocForm;
  year?: number;
  publisher?: string;
  isbn?: string;
  genres?: string[];
  pages?: number;
  tags?: string[];
  favorite?: boolean;
  /** The work in Open Library, and when it was asked for: a book that is not there is not asked about again. */
  work?: string;
  looked?: number;
  /** The title is only the name of the file, so a better one is welcome. */
  named?: boolean;
  /** What the person wrote by hand, which nothing may change. */
  own?: string[];
  /** Name and size of the file it came from, to recognise it. */
  file?: string;
  /** Chosen from the device but not read yet. It is already in the library, with what its first pages say. */
  waiting?: Waiting;
  saved?: Saved;
  /** The page of the last sentence heard. */
  page?: number;
  /** To be uploaded to this server as soon as it can be. */
  share?: string;
  /** And there, only for me. */
  shareMine?: boolean;
  /** It is also on this server: it came from there or was uploaded. If only I see it there, `twin` is the name it would have for everyone. */
  shared?: { server: string; id: string; private?: boolean; twin?: string };
  /** Some of my notes are on the server. */
  told?: boolean;
  /** The family never knows about it, whatever else is shown. */
  hidden?: boolean;
  /** What to do with the footnotes of this one. Without it, what the settings say. */
  feet?: FootMode;
  /** Its footnotes have been looked for. Before, they were thrown away when a file was read. */
  noted?: boolean;
}

/** A book on the server, for everyone linked to it. */
export interface SharedBook extends Pick<DocMeta, 'id' | 'title' | 'author' | 'kind' | 'lang' | 'chars' | 'chapterOffsets' | 'form' | 'year' | 'publisher' | 'isbn' | 'genres' | 'pages' | 'work' | 'looked' | 'named' | 'own' | 'source' | 'file'> {
  /** The device that uploaded it, and when, in seconds. */
  by: string;
  /** I uploaded it, so I can remove it. Older servers do not say, and let anyone do it. */
  mine?: boolean;
  /** Only the person who uploaded it sees it. */
  private?: boolean;
  twin?: string;
  added: number;
  size: number;
  cover: boolean;
  original: boolean;
}

/** Audio downloaded on purpose, to listen without the server. */
export interface Saved {
  voice: VoiceRef;
  /** For each chapter, its stretch of sentences: from the first one to before the second. */
  parts: Record<number, [number, number]>;
  /** Sentences asked for, and how many are here. */
  total: number;
  have: number;
  seconds: number;
  size: number;
  /** When it was asked for: the first goes first. */
  at: number;
  done?: boolean;
  /** Why it stopped, when it needs the person. */
  why?: string;
  detail?: string;
  /** The translation that was downloaded. Without it, the original. */
  to?: string;
  /** The voices its characters have in it, which stay even if they are given others to be heard with another narrator. */
  voices?: Cast['voices'][string];
  /** Until all of it is translated, the sentences of `parts` are not settled: from and up to what paragraph of each chapter. */
  blocks?: Record<number, [number, number]>;
  /** How its footnotes were going to be read when `parts` was counted, and the voice they have. Without it, they were not. */
  feet?: Feet;
  foot?: string;
}

export interface Waiting {
  /** Where it is on the phone. In a browser the file itself is kept here instead. */
  path?: string;
  /** How many times reading it began without an end, which means that it takes the app down. */
  tries?: number;
  /** Why it could not be read. */
  why?: string;
}

/** What the file declares, apart from its text. */
export interface Facts {
  year?: number;
  /** When the file was made, which says little about a book. */
  made?: number;
  publisher?: string;
  isbn?: string;
  subjects?: string[];
  pages?: number;
  landscape?: boolean;
}

export interface ParsedDoc {
  title: string;
  author?: string;
  lang?: string;
  chapters: Chapter[];
  cover?: Blob;
  facts?: Facts;
  named?: boolean;
}

/** A piece of text spoken in one go: a sentence, or a few very short ones. */
export interface Segment {
  index: number;
  block: number;
  from: number;
  to: number;
  text: string;
  /** Part of a program, which makes no sense aloud. */
  code?: boolean;
  /** In a paragraph divided by who speaks. Without `turn`, it is told and not said. */
  said?: Pick<Talk, 'turn' | 'who' | 'sure'>;
  /** Of a footnote: which one. Its characters are counted from the end of the paragraph on. */
  foot?: number;
  /** Of a footnote: up to where the text of its paragraph had been read. */
  after?: number;
  /** It only says that a footnote comes next. */
  label?: boolean;
  mute?: boolean;
  /** The numbers of notes inside it, counted from its beginning. */
  calls?: [number, number][];
}

export interface VoiceRef {
  /** Server id, or `device` for the voices built into the phone or computer. */
  source: string;
  engine: string;
  id: string;
  name: string;
  lang: string;
}

export interface Voice {
  engine: string;
  id: string;
  name: string;
  lang: string;
  gender?: 'f' | 'm' | 'n';
  description?: string;
  /** The voice was made for this language, rather than merely able to read it. */
  native?: boolean;
  /** A voice of this device that needs internet. */
  network?: boolean;
  /** Of those for characters: the narrator it comes from, how high it is, and the ages it suits, the best first. */
  of?: string;
  hz?: number;
  ages?: number[];
}

export interface ServerConfig {
  id: string;
  name: string;
  kind: 'aedo' | 'openai';
  url: string;
  token?: string;
  /** Other addresses of the same server: at home, through Tailscale, through a tunnel. */
  others?: string[];
  /** Keeps books for everyone linked to it. Older servers do not. */
  library?: boolean;
  /** And the notes that each one wants to show. */
  notes?: boolean;
  /** And books that only the person who uploads them sees. */
  private?: boolean;
  /** Its administrator does not let me upload books. */
  noUpload?: boolean;
  /** It takes notes of books that are not there, with what each one shows. */
  apart?: boolean;
  /** Who uses it, and who I am in the family. Another device of mine, or the administrator, has to be `sure` of it. */
  use?: Use;
  me?: Person & { sure?: boolean };
  /** What this device shows to the family. Nothing, unless the person turns it on here. Without it, they have not been asked. */
  show?: Partial<Record<Shown, boolean>>;
  /** My new notes begin in sight of the family. */
  noteOpen?: boolean;
  /** What is read here goes to the other devices of the person. It is turned on here. */
  sync?: boolean;
  /** Asked who uses it, its administrator left it for later. */
  useLater?: boolean;
  /** Only for OpenAI-compatible servers. */
  model?: string;
  addedAt: number;
}

/** When a language model does not fit next to the voice: to take turns with it, to wait until there is room, or to use the small one. */
export type How = 'turn' | 'wait' | 'small';

export interface EngineInfo {
  id: string;
  name: string;
  tagline: string;
  description: string;
  state: 'available' | 'installing' | 'installed' | 'loading' | 'ready' | 'error';
  recommended?: boolean;
  fits: boolean;
  /** Why the graphics card cannot run it, when it is not a matter of memory. */
  problem?: string | null;
  needs_gpu: boolean;
  vram_mb: number;
  disk_mb: number;
  license: string;
  languages: string[];
  progress?: { step: string; percent: number | null };
  error?: string;
}

export interface ServerInfo {
  name: string;
  version: string;
  device: { name: string; kind: string; vram_total_mb: number; vram_used_mb: number };
  engines: EngineInfo[];
  /** Reads scanned pages. Older servers do not have it. */
  ocr?: EngineInfo;
  /** The language models, the languages they translate into today, and whether they recognise characters. */
  texts?: EngineInfo[];
  translate?: string[];
  cast?: boolean;
  default_engine: string | null;
  addresses?: string[];
  /** Prepares a whole book on its own and hands it over later. Older servers do not. */
  batch?: boolean;
  /** Tells how its graphics card is and what each job would take. Older servers do not. */
  card?: boolean;
  /** Its administrator has stopped the jobs that are not listening. */
  paused?: boolean;
  /** Changes with anything the app shows of it. Servers that give it tell at once when it does. */
  changes?: string;
  /** The books it shares, and a number that changes with them. Older servers do not have it. */
  library?: { books: number; rev: number; notes?: boolean; private?: boolean; /** Those that only their owner sees. Only its administrator is told. */ hidden?: { books: number; used: number }; /** How it looks, which its administrator decides. */ view?: LibraryView | null; /** In bytes: what they take, the most they can take, and what is left on the disk. */ used?: number; limit?: number; free?: number; /** Whether I may upload, and how many new ones are left for today. */ upload?: { may: boolean; day: number | null; left: number | null } };
  /** Whether this device carries what it reads to others of the person. `rev` changes with what those bring. Older servers do not have it. */
  sync?: { state: 'off' | 'waiting' | 'on'; rev?: number; /** Those that another one of them has to accept. */ asks?: { device: string; name: string }[] };
  /** Who uses it and whether someone has said so. Its administrator (`owner`) decides; `manage` is for what belongs to everyone. */
  use?: Use;
  chosen?: boolean;
  owner?: boolean;
  manage?: boolean;
  /** To its administrator: devices linked since they last looked, and a newer version of the server. */
  arrivals?: { id: string; name: string; /** Who invited it. Empty, from the computer itself. */ by: string; created: number }[];
  update?: string | null;
  /** With `hands`, this device administers the server until its person is known: then they do. */
  family?: { rev: number; me: (Person & { sure?: boolean }) | null; hands?: boolean; apart?: boolean; /** Right now it does not know who anyone is. */ lost?: boolean };
}

/** Who may upload books, as its administrator sees it. They are people in a family, and devices otherwise. */
export interface Uploads {
  who: 'all' | 'some';
  /** How many each one may upload in a day. */
  day: number | null;
  people: { id: string; name: string; color?: number; admin: boolean; may: boolean; today: number }[];
}

/** A device that says it is of someone who already had another. */
export interface Claim {
  device: string;
  name: string;
  person: string;
}

export interface LinkedDevice {
  id: string;
  name: string;
  created: number;
  seen: number;
  me: boolean;
  owner?: boolean;
  /** This one may unlink it. */
  may?: boolean;
  /** Their name in the family. */
  person?: string;
}
