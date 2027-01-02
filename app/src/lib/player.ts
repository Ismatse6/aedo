import { clip, clipKey, isSaved, lasts } from './clips';
import { castKey, change, changed, dress, fill, give, mayCast, NARRATOR, undress } from './cast';
import { putDoc, type AudioClip } from './db';
import { loadDeviceVoices } from './device';
import { feetOf, sameFeet, saidOf, voiceIn } from './foot';
import { t } from './i18n';
import { baseLang } from './lang';
import { library, newId, toast } from './library';
import { base64, isNative, native } from './native';
import { placeAt, rest, segmentAt, segmentBlocks, wordTimeline } from './segment';
import { forget as gone } from './notes';
import { ServerError, type ServerProblem } from './server';
import { activeServer, settings } from './settings';
import { PAGE, pageAt, pagesOf } from './pages';
import { refreshServer, resolveVoice, sameVoice, serverOf, standInVoice, status, voiceOf, wake } from './speech';
import { moment } from './sign';
import { Store } from './store';
import { arrived, closest, contentOf, faceOf, follow, FOOT, into, isTurned, isWhole, look, seat, shownIn, stamp, translating, turned, turningOf, unfollow } from './tongue';
import type { Chapter, DocContent, DocMeta, How, Mark, Place, Segment, VoiceRef } from './types';

export interface PlayerState {
  doc: DocMeta | null;
  content: DocContent | null;
  chapter: number;
  segments: Segment[];
  index: number;
  playing: boolean;
  /** Playback was requested and the audio is still on its way. */
  waiting: boolean;
  problem: ServerProblem | 'no-voice' | 'device' | null;
  voice: VoiceRef | null;
  /** The server does not answer and a voice of this device is reading in its place. */
  standIn: boolean;
  /** When the timer runs out (ms), or `chapter`. */
  sleep: number | 'chapter' | null;
  ended: boolean;
  /** Grows each time the person goes somewhere else, so that the text goes there with them. */
  jumps: number;
}

export const player = new Store<PlayerState>({
  doc: null, content: null, chapter: 0, segments: [], index: 0, playing: false, waiting: false, problem: null, voice: null, standIn: false, sleep: null, ended: false, jumps: 0,
});

const AHEAD = 5;
/** What is prepared just in case: the server knows that nobody is listening yet. */
const SPARE = 30;
/** About how many characters are spoken per second at normal speed. */
export const CPS = 15.5;

/** How long to wait for a server that stops answering: less when another voice can take over. */
const PATIENCE = 60000;
const PATIENCE_WITH_STAND_IN = 5000;
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

let audio: HTMLAudioElement | null = null;
let url = '';
/** The next sentence, waiting in a second player so that it starts with no gap. */
let ready: { key: string; text: string; pause: number; clip: AudioClip; a: HTMLAudioElement | null; url: string } | null = null;
let idle: HTMLAudioElement | null = null;
/** Safari only trusts the player that was tapped: there one does it all. */
const ONE = typeof navigator !== 'undefined' && /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
/** What this device takes from the order to play until it sounds, in seconds. Measured as it goes. */
let lag = 0.08;
let turn: ReturnType<typeof setTimeout> | undefined;
/** Changes with every jump, so that late answers from the previous position are ignored. */
let run = 0;
let ahead = new AbortController();
/** The sentence being prepared while nothing plays. */
let soon = new AbortController();
/** Something has sounded since the last time play was pressed. */
let heard = false;
/** The previous sentence could not be generated and was left out. */
let skipped = false;
let loaded: { key: string; words: ReturnType<typeof wordTimeline>; spoken: string; pause: number; /** Silence at the end of the audio, besides the pause. */ tail?: number } | null = null;
/** When it is worth trying the server again. */
let tryAgainAt = 0;
let askAgainAt = 0;
/** Times in a row that the server's voice could not go on. */
let misses = 0;
/** When the voice of the browser was last cut in the middle of something. */
let silenced = 0;
let utter: { started: number; rate: number; char: number } | null = null;
/** Seconds of the sentence that had been heard at the pause, until it goes on. Undefined when the reading was not stopped here, but sent here. */
let paused: number | undefined;
/** From where the current sentence has to begin, until it does: a second of it, or some seconds before its end. */
let start: { at: number } | { left: number } | null = null;

const segsCache = new WeakMap<Chapter, { lang: string; segs: Segment[] }>();
function segmentsOf(d: DocMeta, c: DocContent, chapter: number): Segment[] {
  const ch = c.chapters[chapter];
  if (!ch) return [];
  const old = segsCache.get(ch);
  if (old?.lang === d.lang) return old.segs;
  const segs = segmentBlocks(ch.blocks, d.lang);
  segsCache.set(ch, { lang: d.lang, segs });
  return segs;
}
/** The voice of a sentence: that of whoever says it, when the narrator is this one. */
export const toned = (s: Segment, main: VoiceRef) => {
  const { doc, content } = player.get();
  return voiceIn(content, s, main, kept(doc));
};
const kept = (doc: DocMeta | null) => (doc?.saved && doc.saved.to === shownIn(doc) ? doc : undefined);
/** The person went by hand to something that is usually left out, like the bibliography: then it is read. */
let wanted = false;
/** What is said of a sentence when the narrator is this one. */
const say = (s: Segment, main: VoiceRef) => {
  const { doc, content } = player.get();
  return saidOf(content, s.mute && wanted ? { ...s, mute: undefined } : s, main, opts(), kept(doc));
};
/** Still in its own language, in the middle of a translation. */
const isRaw = (c: DocContent | null, chapter: number, s?: Segment) => !!s && !!c?.chapters[chapter]?.blocks[s.block]?.raw;

const opts = () => {
  const { skipCitations, skipUrls, skipParens } = settings.get();
  return { skipCitations, skipUrls, skipParens };
};

function element(): HTMLAudioElement {
  return (audio ??= newElement());
}

function newElement(): HTMLAudioElement {
  const a = new Audio();
  a.preload = 'auto';
  a.addEventListener('ended', () => {
    // The silence that claims the speaker also "ends": only a finished sentence moves the reading on.
    if (a === audio && loaded && a.src === url && player.get().playing) void step(1, true);
  });
  // Another app took the speaker, or the headphones were unplugged.
  a.addEventListener('pause', () => {
    if (a === audio && !a.ended && player.get().playing && !player.get().waiting && a.src === url) pause();
  });
  a.addEventListener('error', () => {
    if (a === audio && player.get().playing && a.src === url && url) fail('failed');
  });
  for (const e of ['playing', 'ratechange', 'seeked']) a.addEventListener(e, () => a === audio && link());
  return a;
}

/**
 * How long before the end of this sentence the next one starts, in seconds.
 * The audio of the server ends in silence, and there they may overlap. In the middle of a sentence the voice barely stops.
 */
function overlap(): number {
  if (!loaded?.tail) return 0;
  const inside = loaded.pause <= 0.02 ? (/[\p{L}\p{N}]$/u.test(loaded.spoken) ? 0.17 : 0.09) : 0;
  return Math.min((ONE ? 0 : lag) + inside / settings.get().rate, (loaded.pause + loaded.tail) / settings.get().rate);
}

/** Leaves the change to the next sentence set for its moment. If it is not ready by then, it waits for the end of this one. */
function link() {
  clearTimeout(turn);
  const a = audio;
  if (!a || a.src !== url || a.paused || !loaded || !ready || !Number.isFinite(a.duration)) return;
  const wait = (a.duration - a.currentTime) / a.playbackRate - overlap();
  // A timer may come early or late: it looks again when little is left.
  if (wait > 0.012) turn = setTimeout(link, wait > 0.3 ? (wait - 0.2) * 1000 : wait * 1000);
  else if (!a.ended && player.get().playing) void step(1, true);
}

function forget() {
  clearTimeout(turn);
  if (ready?.url) URL.revokeObjectURL(ready.url);
  if (ready?.a) idle = ready.a;
  ready = null;
}

/** Puts the next sentence in the other player. */
function hold(key: string, text: string, pause: number, clip: AudioClip) {
  if (ready?.key === key && ready.text === text && ready.pause === pause) return link();
  forget();
  ready = { key, text, pause, clip, a: null, url: '' };
  if (!ONE) {
    const a = idle ?? newElement();
    idle = null;
    a.src = URL.createObjectURL(new Blob([clip.data], { type: clip.mime }));
    ready = { ...ready, a, url: a.src };
    a.defaultPlaybackRate = a.playbackRate = settings.get().rate;
  }
  link();
}

/** The browser speaks by itself, without giving us the audio. */
const isLive = (v: VoiceRef) => v.source === 'device' && !isNative;

function fail(problem: PlayerState['problem']) {
  player.set({ playing: false, waiting: false, problem });
  session();
}

export async function openDoc(id: string): Promise<boolean> {
  const cur = player.get();
  if (cur.doc?.id === id && cur.content) return true;
  const kept = library.get().docs.find((d) => d.id === id);
  const content = kept && (await contentOf(kept));
  // Another device may have moved it in the meantime.
  const own = library.get().docs.find((d) => d.id === id);
  if (!own || !content) return false;
  const doc = faceOf(own, content);
  if (player.get().doc?.id !== id) {
    leave();
    stop();
  }
  const at = seat(own, content);
  const chapter = Math.min(at.chapter, content.chapters.length - 1);
  const segments = segmentsOf(doc, content, chapter);
  paused = own.within;
  player.set({
    doc, content, chapter, segments, index: Math.min(at.segment, Math.max(0, segments.length - 1)), problem: null,
    voice: voiceOf(doc) ?? standInVoice(doc.lang), standIn: false, ended: false,
  });
  if (doc.progress > 0.003) moveLast();
  void savePosition(true);
  if (own.came) {
    said(id, own.came.by, own.came.back);
    void patchDoc(id, { came: undefined });
  }
  session();
  void wake(() => player.get().voice).then(() => prepare(0));
  bring();
  return true;
}

/** The open document no longer needs to be translated for reading. */
function leave() {
  const { doc } = player.get();
  if (doc?.tongue) unfollow(doc.id, doc.tongue.to, 'read');
}

export function closeDoc() {
  leave();
  stop();
  player.set({ doc: null, content: null, segments: [], index: 0, chapter: 0, problem: null, ended: false, sleep: null });
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

async function savePosition(now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    saveTimer = undefined;
    const { doc, content, chapter, index, segments, ended, playing } = player.get();
    if (!doc || !content) return;
    const latest = library.get().docs.find((d) => d.id === doc.id);
    if (!latest) return;
    const here = segments[index];
    if (doc.tongue?.on) look(doc.id, doc.tongue.to, [chapter, here?.block ?? 0], isRaw(content, chapter, here));
    const place = here && stamp({ chapter, ...placeAt(here) }, content, doc);
    const { stop } = latest;
    // Opening a book is not reading it: another device may have gone further.
    const still = stop ? stop.chapter === chapter && segmentAt(segments, into(stop, content, doc)) === index : latest.position.chapter === chapter && latest.position.segment === index;
    const next: DocMeta = { ...latest, ...(place && (!still || (ended && !latest.finishedAt)) && { stop: { ...place, at: moment() } }), position: { chapter, segment: index }, within: start ? ('at' in start ? start.at : undefined) : (paused ?? (playing && now ? elapsed() : undefined)), spot: doc.tongue?.on || content.cast || content.feet ? place : undefined, progress: ended ? 1 : progressAt(doc, content, chapter, segments[index]), openedAt: Date.now(), page: pageAt(latest, content, chapter, segments[index]) };
    // PDFs added before their pages were counted.
    if (!next.pages && content.chapters.some((c) => c.blocks.some((b) => b.lines))) next.pages = pagesOf(latest, content);
    if (ended) next.finishedAt = moment();
    // Where another device finished it, it stays finished until it is read again.
    else if (still && latest.finishedAt) next.progress = latest.progress;
    else if (next.progress < 0.98) delete next.finishedAt;
    library.set((l) => ({ docs: l.docs.map((d) => (d.id === next.id ? next : d)) }));
    void putDoc(next).catch(() => {});
  };
  if (now) write();
  else saveTimer = setTimeout(write, 600);
}

/** What is about to be noted down, now. */
export const flush = () => void (saveTimer !== undefined && savePosition(true));

/** Seconds of the current sentence that have been heard, at normal speed. */
function elapsed(): number | undefined {
  if (utter) return Math.max(0, ((Date.now() - utter.started) / 1000) * utter.rate);
  return loaded && audio && url && audio.src === url ? Math.round(audio.currentTime * 10) / 10 : undefined;
}

/** Characters from the beginning of the document. */
function offset(d: DocMeta, c: DocContent, chapter: number, s?: Omit<Place, 'chapter'>): number {
  let n = d.chapterOffsets[chapter] ?? 0;
  const blocks = c.chapters[chapter]?.blocks ?? [];
  if (s) {
    for (let i = 0; i < s.block; i++) n += blocks[i]?.text.length ?? 0;
    // The notes are after their paragraph, and count for nothing.
    n += Math.min(s.from, blocks[s.block]?.text.length ?? s.from);
  }
  return n;
}
export const progressAt = (d: DocMeta, c: DocContent, chapter: number, s?: Segment): number => (d.chars ? Math.min(1, offset(d, c, chapter, s) / d.chars) : 0);

// Where one was, and the bookmarks

/** After going to another part of the book, how many characters are heard there before that is the place: some 45 seconds. */
const SETTLED = 700;
let listened = 0;

/** Whether a place is far from the sentence where the reading is. */
export function away(s: PlayerState, p: Place | undefined): boolean {
  const { doc, content, chapter, segments, index } = s;
  if (!doc || !content || !p) return false;
  return Math.abs(offset(doc, content, p.chapter, p) - offset(doc, content, chapter, segments[index])) > PAGE;
}

const setLast = (id: string, last: DocMeta['last']) => {
  library.set((l) => ({ docs: l.docs.map((d) => (d.id === id ? { ...d, last } : d)) }));
  player.set((p) => (p.doc?.id === id ? { doc: { ...p.doc, last } } : {}));
};

/** It goes with the reading. While only looking around, it waits where the voice was. */
function moveLast() {
  const { doc, chapter, segments, index } = player.get();
  const s = segments[index];
  if (!doc || !s || (listened < SETTLED && away(player.get(), doc.last))) return;
  setLast(doc.id, placed({ chapter, ...placeAt(s), at: Date.now() }));
}

/** From here on, this is where the reading is. */
export function stayHere() {
  const { doc, chapter, segments, index } = player.get();
  const s = segments[index];
  if (!doc || !s) return;
  setLast(doc.id, placed({ chapter, ...placeAt(s), at: Date.now() }));
  void savePosition(true);
}

/** A place of the open text, which may be a translation, ready to be kept. */
export function placed<P extends Place>(p: P): P {
  const { doc, content } = player.get();
  return doc && content ? stamp(p, content, doc) : p;
}

const marksNow = (id: string) => library.get().docs.find((d) => d.id === id)?.marks ?? [];
export const addMark = (id: string, { chapter, block, from }: Place) => patchDoc(id, { marks: [...marksNow(id), placed({ id: newId(), chapter, block, from, at: moment() })] });
export async function dropMark(id: string, mark: string) {
  // All at once: what comes from another device in the meantime must not bring it back.
  await Promise.all([patchDoc(id, { marks: marksNow(id).filter((m) => m.id !== mark) }), gone(id, mark)]);
}
/** With another name: for the other devices, the one that was taken away is gone. */
export const restoreMark = (id: string, m: Mark) => patchDoc(id, { marks: [...marksNow(id).filter((x) => x.id !== m.id), { ...m, id: newId() }] });

// From another device

/** Where the reading of a document is, by its place in the text. */
export function stopOf(d: DocMeta, c: DocContent): Place | undefined {
  const face = faceOf(d, c);
  const { chapter, segment } = seat(d, c);
  const s = segmentsOf(face, c, chapter)[segment];
  return s && stamp({ chapter, ...placeAt(s) }, c, face);
}
/** What its card says when the reading is there. Undefined when the text does not have that place. */
export function seatAt(d: DocMeta, c: DocContent, p: Place): Pick<DocMeta, 'position' | 'spot' | 'page' | 'progress'> | undefined {
  const face = faceOf(d, c);
  const segs = segmentsOf(face, c, p.chapter);
  if (!segs.length) return;
  const segment = segmentAt(segs, into(p, c, face));
  const s = segs[segment];
  const spot = d.tongue?.on || c.cast || c.feet ? stamp({ chapter: p.chapter, ...placeAt(s) }, c, face) : undefined;
  return { position: { chapter: p.chapter, segment }, spot, page: pageAt(d, c, p.chapter, s), progress: progressAt(face, c, p.chapter, s) };
}
/** So far apart that whoever reads would notice. */
export function far(d: DocMeta, c: DocContent, a: Place, b: Place): boolean {
  const face = faceOf(d, c);
  const [x, y] = [a, b].map((p) => offset(face, c, p.chapter, into(p, c, face)));
  return Math.abs(x - y) > PAGE;
}

/** Another device went on with this document. If it is the open one it goes there, unless someone is listening to it here. */
export function arrive(id: string, p: Place, by: string) {
  const { playing, chapter, segments, index, doc, content } = player.get();
  const s = segments[index];
  if (doc?.id !== id || !content || !s) return;
  const back = placed({ chapter, ...placeAt(s) });
  const gone = far(doc, content, back, p);
  if (playing) {
    void patchDoc(doc.id, { stop: { ...back, at: moment() } });
    if (gone) toast(t('syncAhead', { d: by }), 'info', { label: t('syncGo'), run: () => void (player.get().doc?.id === id && goPlace(p)) }, 'sync');
    return;
  }
  listened = SETTLED;
  goPlace(p, false);
  if (gone) said(id, by, back);
}
const said = (id: string, by: string, back: Place) => toast(t('syncCame', { d: by }), 'info', { label: t('syncBack'), run: () => void (player.get().doc?.id === id && goPlace(back)) }, 'sync');

/** Goes to a place that was kept: a bookmark, a note or where one was. */
export function goPlace(p: Place, autoplay?: boolean) {
  const { doc, content } = player.get();
  if (!doc || !content?.chapters[p.chapter]) return;
  goTo(p.chapter, segmentAt(segmentsOf(doc, content, p.chapter), into(p, content, doc)), autoplay);
}

/** Position for a fraction of the whole document, used by the progress bar. */
export function locate(d: DocMeta, c: DocContent, f: number): { chapter: number; segment: number } {
  let n = Math.max(0, Math.min(1, f)) * d.chars;
  let chapter = 0;
  while (chapter + 1 < c.chapters.length && d.chapterOffsets[chapter + 1] <= n) chapter++;
  n -= d.chapterOffsets[chapter] ?? 0;
  const segs = segmentsOf(d, c, chapter);
  const starts: number[] = [];
  let acc = 0;
  for (const b of c.chapters[chapter].blocks) {
    starts.push(acc);
    acc += b.text.length;
  }
  let segment = 0;
  for (const s of segs) {
    if (s.foot !== undefined) continue;
    if (starts[s.block] + s.from > n) break;
    segment = s.index;
  }
  return { chapter, segment };
}

/** `quiet`: it is not the person who goes there, so the text stays where they have it. */
export function goTo(chapter: number, segment: number, autoplay?: boolean, quiet = false) {
  const { doc, content, playing, jumps } = player.get();
  const from = { chapter: player.get().chapter, ...(player.get().segments[player.get().index] ?? { block: 0, from: 0 }) };
  if (!doc || !content || !content.chapters[chapter]) return;
  const segments = segmentsOf(doc, content, chapter);
  halt();
  wanted = !!segments[Math.max(0, Math.min(segment, segments.length - 1))]?.mute;
  player.set({ chapter, segments, index: Math.max(0, Math.min(segment, segments.length - 1)), ended: false, problem: null, jumps: quiet ? jumps : jumps + 1 });
  if (away(player.get(), from)) listened = 0;
  moveLast();
  void savePosition();
  if (autoplay ?? playing) void play();
  else {
    session();
    prepare();
  }
}

function neighbour(chapter: number, index: number, dir: 1 | -1): { chapter: number; index: number } | null {
  const { doc, content } = player.get();
  if (!doc || !content) return null;
  let c = chapter;
  let i = index + dir;
  let segs = segmentsOf(doc, content, c);
  while (i < 0 || i >= segs.length) {
    c += dir;
    if (c < 0 || c >= content.chapters.length) return null;
    segs = segmentsOf(doc, content, c);
    i = dir > 0 ? 0 : segs.length - 1;
  }
  return { chapter: c, index: i };
}

/** Whether there is something to hear there. */
function audible(at: { chapter: number; index: number }, voice: VoiceRef): boolean {
  const { doc, content } = player.get();
  return isRaw(content, at.chapter, segmentsOf(doc!, content!, at.chapter)[at.index]) || !!say(segmentsOf(doc!, content!, at.chapter)[at.index], voice);
}

/** Moves one sentence. When the voice gets there by itself, the timers apply. */
export async function step(dir: 1 | -1, natural = false) {
  const { chapter, index, sleep, voice } = player.get();
  let next = neighbour(chapter, index, dir);
  // Going back to something that is not said would bring the voice here again.
  while (!natural && next && voice && !audible(next, voice)) next = neighbour(next.chapter, next.index, dir);
  if (!next) {
    if (dir > 0) {
      halt();
      player.set({ playing: false, waiting: false, ended: true, sleep: null });
      const { doc } = player.get();
      if (doc?.last) setLast(doc.id, undefined);
      void savePosition(true);
      session();
    } else goTo(chapter, 0);
    return;
  }
  if (natural) listened += player.get().segments[index].text.length;
  // What is not said is passed over here, one after another: a long bibliography has thousands. In each chapter the timers are looked at.
  while (natural && voice && next.chapter === chapter && !audible(next, voice)) {
    if (!player.get().segments[next.index].mute) wanted = false;
    const more = neighbour(chapter, next.index, 1);
    if (!more) break;
    next = more;
  }
  if (natural && ((typeof sleep === 'number' && Date.now() >= sleep) || (sleep === 'chapter' && next.chapter !== chapter))) {
    halt();
    paused = 0;
    const { doc, content } = player.get();
    player.set({ playing: false, waiting: false, sleep: null, chapter: next.chapter, index: next.index, segments: segmentsOf(doc!, content!, next.chapter) });
    moveLast();
    void savePosition(true);
    session();
    return;
  }
  if (natural) {
    // It was of the sentence that is left behind.
    start = null;
    const { doc, content } = player.get();
    if (next.chapter !== chapter) player.set({ chapter: next.chapter, segments: segmentsOf(doc!, content!, next.chapter), index: next.index });
    else player.set({ index: next.index });
    moveLast();
    void savePosition();
    await speak();
  } else goTo(next.chapter, next.index);
}

export function stepBlock(dir: 1 | -1) {
  const { segments, index, chapter } = player.get();
  const block = segments[index]?.block;
  if (block === undefined) return;
  if (dir > 0) {
    const i = segments.findIndex((s) => s.block > block);
    if (i >= 0) goTo(chapter, i);
    else {
      const n = neighbour(chapter, segments.length - 1, 1);
      if (n) goTo(n.chapter, n.index);
    }
    return;
  }
  const first = segments.findIndex((s) => s.block === block);
  if (index > first) return goTo(chapter, first);
  const prev = neighbour(chapter, first, -1);
  if (!prev) return goTo(chapter, 0);
  const { doc, content } = player.get();
  const segs = segmentsOf(doc!, content!, prev.chapter);
  goTo(prev.chapter, segs.findIndex((s) => s.block === segs[prev.index].block));
}

/** Leaves a document as if it had never been opened. If it is the open one, it stays there, at its first sentence. */
export async function restart(id: string) {
  if (player.get().doc?.id === id) {
    pause();
    goTo(0, 0, false);
  }
  await patchDoc(id, { finishedAt: undefined, progress: 0, position: { chapter: 0, segment: 0 }, within: undefined, spot: undefined, last: undefined, stop: { chapter: 0, block: 0, from: 0, at: moment() } });
}

type Seat = { chapter: number; index: number };

/** Where to go on from after a pause, when it is in the same sentence or at the beginning of its paragraph. Null: it is further back. */
function resumeHere(from: number): (Seat & { at: number }) | null {
  const { chapter, segments, index } = player.get();
  const { onResume, backSeconds, rate } = settings.get();
  if (onResume === 'exact') return { chapter, index, at: from };
  if (onResume === 'sentence') return { chapter, index, at: 0 };
  if (onResume === 'block') return { chapter, index: segments.findIndex((s) => s.block === segments[index].block), at: 0 };
  const at = from - backSeconds * rate;
  return at >= 0 || !neighbour(chapter, index, -1) ? { chapter, index, at: Math.max(0, at) } : null;
}

/** The sentence that was sounding some seconds before the beginning of this one, and how much of it was left. */
async function before(seconds: number, voice: VoiceRef): Promise<Seat & { left: number }> {
  const { doc, content, chapter, index } = player.get();
  let at: Seat & { left: number } = { chapter, index, left: Infinity };
  let last = at;
  for (let left = seconds; left > 0; ) {
    const seat = neighbour(at.chapter, at.index, -1);
    if (!seat) return { ...at, left: Infinity };
    at = { ...seat, left };
    const segs = segmentsOf(doc!, content!, seat.chapter);
    const text = say(segs[seat.index], voice);
    if (!text) continue;
    const pause = rest(segs, seat.index, content!.chapters[seat.chapter].blocks);
    const known = await lasts(clipKey(doc!.id, toned(segs[seat.index], voice), text, pause, shownIn(doc!)));
    // Without its server, it does not leave what is here for something that cannot be heard.
    if (!known && voice.source !== 'device' && (doc!.saved || status.get().state !== 'online')) return last;
    left -= known || text.length / CPS + pause;
    last = { ...at, left: Infinity };
  }
  return at;
}

export async function play() {
  const { doc, ended, segments } = player.get();
  if (!doc) return;
  if (ended) {
    player.set({ ended: false });
    goTo(0, 0, false);
  }
  if (!segments.length) return;
  wanted ||= !!player.get().segments[player.get().index]?.mute;
  const a = element();
  let voice = voiceOf(doc);
  let standIn = false;
  const server = activeServer(settings.get());
  if (!voice) {
    // Pressed so soon that nobody has answered yet.
    claim(a);
    const mine = ++run;
    player.set({ playing: true, waiting: true, problem: null });
    await Promise.all([loadDeviceVoices(), server && status.get().state !== 'offline' ? refreshServer() : null]);
    if (mine !== run || !player.get().playing) return;
    voice = voiceOf(doc);
  }
  if (server && voice?.source !== 'device' && (!voice || (player.get().standIn && status.get().state !== 'online'))) {
    voice = standInVoice(doc.lang) ?? voice;
    standIn = voice?.source === 'device';
  }
  if (!voice) return player.set({ problem: 'no-voice', voice: null, playing: false, waiting: false });
  if (voice.source === server?.id && settings.get().lastVoices[baseLang(doc.lang)]?.id !== voice.id)
    settings.set((s) => ({ lastVoices: { ...s.lastVoices, [baseLang(doc.lang)]: voice } }));
  const changed = player.get().voice?.id !== voice.id || player.get().voice?.source !== voice.source;
  const from = paused;
  const to = from === undefined ? undefined : resumeHere(from);
  const same = to !== null && (!to || (to.index === player.get().index && to.chapter === player.get().chapter));
  const resume = same && !start && !changed && !isLive(voice) && loaded && loaded.key === currentKey(voice) && a.src === url && !a.ended && url;
  player.set({ playing: true, waiting: false, problem: null, voice, standIn });
  heard = false;
  skipped = false;
  // Before the audio arrives: on Android this keeps the app alive if the phone is locked while the engine loads.
  session();
  if (resume) {
    a.playbackRate = settings.get().rate;
    if (to && to.at < a.currentTime) a.currentTime = to.at;
    paused = undefined;
    try {
      await a.play();
      prefetch(run);
    } catch {
      pause();
    }
    return session();
  }
  if (!isLive(voice)) claim(a);
  if (from !== undefined) {
    const mine = ++run;
    const { backSeconds, rate } = settings.get();
    let seat: Seat & ({ at: number } | { left: number }) = to!;
    while (!to) {
      const { content } = player.get();
      seat = await before(backSeconds * rate - from, voice);
      if (mine !== run || !player.get().playing) return;
      // A paragraph translated in the meantime has other sentences.
      if (player.get().content === content) break;
    }
    const { doc: d, content } = player.get();
    paused = undefined;
    if (!same) {
      ahead.abort();
      forget();
      loaded = null;
      player.set({ chapter: seat.chapter, index: seat.index, segments: segmentsOf(d!, content!, seat.chapter) });
      void savePosition();
    }
    start = 'at' in seat ? { at: seat.at } : { left: seat.left };
  }
  await speak();
}

/** Phones only allow sound that starts from a tap: claim the element now, while the tap still counts. */
function claim(a: HTMLAudioElement) {
  if (a.src && a.src !== url) return;
  a.src = SILENCE;
  void a.play().catch(() => {});
}

/** By its place and not by its number, which changes when a translated paragraph arrives before it. */
const keyOf = (doc: string, chapter: number, s: Segment | undefined, v: VoiceRef) => `${doc}:${chapter}:${s?.block}.${s?.from}:${v.source}:${s ? toned(s, v).id : v.id}`;
const currentKey = (v: VoiceRef) => {
  const { doc, chapter, segments, index } = player.get();
  return keyOf(doc?.id ?? '', chapter, segments[index], v);
};

export function pause() {
  // Stopped again before it sounded, `paused` or `start` still say where it was.
  if (player.get().playing && !start) paused ??= elapsed() ?? 0;
  player.set({ playing: false, waiting: false });
  if (utter) {
    run++;
    utter = null;
    speechSynthesis.cancel();
  }
  clearTimeout(turn);
  audio?.pause();
  idle?.pause();
  ahead.abort();
  void savePosition(true);
  session();
}

export const toggle = () => (player.get().playing ? pause() : void play());

function halt() {
  run++;
  soon.abort();
  ahead.abort();
  forget();
  paused = undefined;
  start = null;
  loaded = null;
  utter = null;
  audio?.pause();
  idle?.pause();
  if (typeof speechSynthesis !== 'undefined') {
    if (speechSynthesis.speaking) silenced = Date.now();
    speechSynthesis.cancel();
  }
}

function stop() {
  if (player.get().doc) void savePosition(true);
  halt();
  player.set({ playing: false, waiting: false });
  if (url) URL.revokeObjectURL(url);
  url = '';
  audio?.removeAttribute('src');
}

/** The server is gone: a voice of this device goes on from the same sentence. */
function takeOver(problem: ServerProblem): boolean {
  const { doc, voice } = player.get();
  const spare = doc && voice?.source !== 'device' ? standInVoice(doc.lang) : null;
  if (!spare) return false;
  // Gone for a moment, it may be back with the next paragraph. One that keeps failing gets longer and longer breaks.
  tryAgainAt = Date.now() + (problem === 'unreachable' && !misses ? 0 : Math.min(300000, 15000 * 2 ** misses));
  misses++;
  askAgainAt = Date.now() + 10000;
  if (problem === 'unreachable' && status.get().state === 'online') {
    status.set({ state: 'offline', problem });
    void refreshServer();
  }
  player.set({ voice: spare, standIn: true, waiting: false });
  toast(t('standInOn'));
  void speak();
  return true;
}

/** At each new paragraph, the stand-in looks whether the server's voice can go on. */
async function handBack(seg: Segment, text: string, pause: number): Promise<VoiceRef | null> {
  const { doc } = player.get();
  const main = doc && voiceOf(doc);
  if (!main || main.source === 'device') return null;
  if (await isSaved(doc.id, toned(seg, main), text, pause, shownIn(doc))) return main;
  // Its server no longer has it: it can only repeat what was downloaded.
  if (!sameVoice(resolveVoice(doc.lang, doc.voice), main)) return null;
  if (status.get().state === 'online') return Date.now() < tryAgainAt ? null : main;
  if (Date.now() > askAgainAt) {
    askAgainAt = Date.now() + 10000;
    void refreshServer();
  }
  return null;
}

/** The voice with this sentence downloaded, when it has to be that one and not the current one. */
async function downloaded(doc: DocMeta, voice: VoiceRef, standIn: boolean, seg: Segment, text: string, pause: number): Promise<VoiceRef | null> {
  const s = doc.saved!;
  const here = await isSaved(doc.id, toned(seg, s.voice), text, pause, shownIn(doc));
  if (sameVoice(voice, s.voice)) {
    if (here) return null;
    // The download ends here, and perhaps its server is another one now.
    const now = resolveVoice(doc.lang, doc.voice);
    return now && now.source !== 'device' && !sameVoice(now, voice) ? now : null;
  }
  const chosen = sameVoice(doc.voice, s.voice);
  return here && (chosen || standIn || (voice.source !== 'device' && status.get().state !== 'online')) ? s.voice : null;
}

async function speak() {
  const { doc, content, chapter, segments, index, standIn } = player.get();
  const seg = segments[index];
  if (!doc || !seg || !player.get().voice) return;
  const mine = ++run;
  if (isRaw(content, chapter, seg)) return untranslated();
  if (!seg.mute) wanted = false;
  const text = say(seg, player.get().voice!);
  if (!text) return void step(1, true);
  loaded = null;
  const pause = rest(segments, index, content!.chapters[chapter].blocks);
  const hot = ready;
  ready = null;
  clearTimeout(turn);
  if (hot && (hot.key !== currentKey(player.get().voice!) || hot.text !== text || hot.pause !== pause)) {
    ready = hot;
    forget();
  } else if (hot) {
    try {
      await sound(hot.clip, text, mine, hot).catch((e) => {
        // A player that nobody has tapped may be refused.
        if (mine === run && hot.a && (e as Error).name === 'NotAllowedError') return sound(hot.clip, text, mine);
        throw e;
      });
      if (mine === run) player.set({ waiting: false });
    } catch (e) {
      if (mine !== run) return;
      if ((e as Error).name !== 'AbortError') fail('failed');
      else if (player.get().playing) again();
    }
    return;
  }
  const other = doc.saved && (await downloaded(doc, player.get().voice!, standIn, seg, text, pause));
  if (mine !== run) return;
  if (other) player.set({ voice: other, standIn: false });
  else if (standIn && segments[index - 1]?.block !== seg.block) {
    const main = await handBack(seg, text, pause);
    if (mine !== run) return;
    if (main) player.set({ voice: main, standIn: false });
  }
  const voice = player.get().voice!;
  if (isLive(voice)) return speakDevice(text, voice, mine);
  const spare = voice.source !== 'device' && standInVoice(doc.lang);
  // Known to be off: without this, a phone away from home would wait minutes for an answer.
  if (spare && status.get().state === 'offline' && !(await isSaved(doc.id, toned(seg, voice), text, pause, shownIn(doc)))) return void (mine === run && takeOver(status.get().problem ?? 'unreachable'));
  if (mine !== run) return;

  ahead.abort();
  ahead = new AbortController();
  // Only say "waiting" when it takes long enough to be noticed.
  const slow = setTimeout(() => mine === run && player.set({ waiting: true }), 180);
  // No answer yet. It may be loading its engine, or it may be gone.
  const doubt = setTimeout(async () => {
    if (!spare) return;
    await refreshServer();
    if (mine === run && !loaded && status.get().state === 'offline') takeOver(status.get().problem ?? 'unreachable');
  }, 5000);
  try {
    let c;
    const since = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        c = await clip({ doc: doc.id, voice: toned(seg, voice), text, pause, lang: doc.lang, to: shownIn(doc), priority: 0, signal: ahead.signal });
        break;
      } catch (e) {
        if (mine !== run) return;
        // The next sentence may have been cancelled by a jump: that is not a failure of this one.
        const aborted = (e as Error).name === 'AbortError';
        const soft = aborted || (e instanceof ServerError && ['busy', 'unreachable', 'failed'].includes(e.problem));
        // Leaving home, the phone takes a while to go from the wifi to mobile data: in the middle of a reading, wait for it.
        const moving = heard && e instanceof ServerError && e.problem === 'unreachable' && Date.now() - since < (spare ? PATIENCE_WITH_STAND_IN : PATIENCE);
        if (!soft || (attempt >= 2 && !moving)) throw e;
        await new Promise((r) => setTimeout(r, aborted ? 0 : 700 * Math.min(4, attempt + 1)));
        if (mine !== run) return;
        if (ahead.signal.aborted) ahead = new AbortController();
      }
    }
    if (mine !== run || !player.get().playing) return;
    await sound(c, text, mine);
    if (mine !== run) return;
    clearTimeout(slow);
    player.set({ waiting: false });
  } catch (e) {
    if (mine !== run) return;
    // Something interrupted it, and it is still wanted.
    if ((e as Error).name === 'AbortError') return void (player.get().playing && again());
    // One sentence the voice cannot say should not silence a book with the phone in a pocket. Two in a row are a real problem.
    if (heard && !skipped && e instanceof ServerError && e.problem === 'failed') {
      skipped = true;
      return void step(1, true);
    }
    const problem = e instanceof ServerError ? e.problem : 'failed';
    if (voice.source === 'device') fail('device');
    else if (!takeOver(problem)) fail(problem);
  } finally {
    clearTimeout(slow);
    clearTimeout(doubt);
  }
}

/** The same sentence from its beginning. If it keeps being cut, it says so instead of staying mute. */
let cuts = { key: '', n: 0, at: 0 };
function again() {
  const { doc, chapter, index } = player.get();
  const key = `${doc?.id}:${chapter}:${index}`;
  cuts = cuts.key === key && Date.now() - cuts.at < 20000 ? { key, n: cuts.n + 1, at: Date.now() } : { key, n: 1, at: Date.now() };
  if (cuts.n > 3) return fail('failed');
  void speak();
}

/** Looks now and then whether the voice that should be sounding really is. */
let seen = { src: '', at: -1, times: 0 };
function watch() {
  const { playing, waiting } = player.get();
  const a = audio;
  if (!playing || waiting || utter || !a || !loaded || a.src !== url || (seen.src === a.src && seen.at !== a.currentTime)) {
    seen = { src: a?.src ?? '', at: a?.currentTime ?? -1, times: 0 };
    return;
  }
  seen = { src: a.src, at: a.currentTime, times: seen.src === a.src ? seen.times + 1 : 0 };
  if (seen.times < 3) return;
  seen.times = 0;
  again();
}
if (typeof window !== 'undefined') setInterval(watch, 1000);

/** Until then, it cannot be sent to a second of it. */
const measured = (a: HTMLAudioElement) =>
  new Promise<void>((done) => {
    if (a.readyState >= 1) return done();
    // Not `abort`: that one is of what was in the player before, and arrives late.
    for (const e of ['loadedmetadata', 'error']) a.addEventListener(e, () => done(), { once: true });
  });

/** Plays the current sentence: in the player where it was waiting, or in the one that has just finished. */
async function sound(c: AudioClip, text: string, mine: number, hot?: NonNullable<typeof ready>) {
  const voice = player.get().voice!;
  const { segments, index } = player.get();
  const before = audio;
  const old = url;
  const a = hot?.a ?? element();
  audio = a;
  url = hot?.url || URL.createObjectURL(new Blob([c.data], { type: c.mime }));
  if (!hot?.a) a.src = url;
  a.defaultPlaybackRate = a.playbackRate = settings.get().rate;
  a.volume = settings.get().volume;
  loaded = { key: currentKey(voice), words: wordTimeline(segments[index].text), spoken: text, pause: c.pause ?? 0, tail: voice.source !== 'device' && c.pause ? 0.15 : 0 };
  // The other one ends its last silence by itself.
  if (before && before !== a) idle = before;
  if (old && old !== url) setTimeout(() => URL.revokeObjectURL(old), hot?.a ? 3000 : 0);
  const from = start && ('at' in start ? start.at : c.duration - start.left);
  if (from && from > 0) {
    await measured(a);
    if (mine !== run || !player.get().playing) return;
    a.currentTime = Math.min(from, Math.max(0, a.duration - 0.3) || 0);
  }
  start = null;
  const since = performance.now();
  await a.play();
  if (mine !== run) return;
  // The promise is kept before anything sounds. How far it has got a moment later tells the truth.
  if (hot?.a)
    setTimeout(() => {
      if (mine !== run || a.paused || a.seeking || a.currentTime <= 0) return;
      const late = (performance.now() - since) / 1000 - a.currentTime / a.playbackRate;
      if (late >= 0 && late < 0.6) lag = Math.min(0.25, lag * 0.5 + late * 0.5);
    }, 400);
  if (isNative && !heard) void native.controls().catch(() => {});
  heard = true;
  skipped = false;
  if (voice.source !== 'device') misses = 0;
  session();
  prefetch(mine);
}

/** Makes the sentence where the reading waits, so that it starts the moment play is pressed. */
function prepare(delay = 500) {
  const id = player.get().doc?.id;
  soon.abort();
  soon = new AbortController();
  const signal = soon.signal;
  setTimeout(() => {
    const { doc, content, chapter, segments, index, playing } = player.get();
    if (signal.aborted || playing || !doc || doc.id !== id || !segments[index] || isRaw(content, chapter, segments[index])) return;
    const voice = voiceOf(doc);
    if (!voice || isLive(voice)) return;
    // Only on the user's own server: others may charge for each sentence.
    if (voice.source !== 'device' && (status.get().state !== 'online' || serverOf(voice)?.kind !== 'aedo')) return;
    const text = say(segments[index], voice);
    if (text) void clip({ doc: doc.id, voice: toned(segments[index], voice), text, pause: rest(segments, index, content!.chapters[chapter].blocks), lang: doc.lang, to: shownIn(doc), priority: SPARE, signal }).catch(() => {});
  }, delay);
}

/** Requests the following sentences so that there are no gaps between them. */
function prefetch(mine: number) {
  const { doc, voice, standIn } = player.get();
  if (!doc || !voice || isLive(voice)) return;
  let first = true;
  const from = player.get().segments[player.get().index]?.block;
  if (ahead.signal.aborted) ahead = new AbortController();
  const signal = ahead.signal;
  let { chapter, index } = player.get();
  void (async () => {
    for (let n = 1; n <= AHEAD; n++) {
      const next = neighbour(chapter, index, 1);
      if (!next || mine !== run || signal.aborted) return;
      ({ chapter, index } = next);
      const { content } = player.get();
      const segs = segmentsOf(doc, content!, chapter);
      if (isRaw(content, chapter, segs[index])) return;
      const text = say(segs[index], voice);
      if (!text) continue;
      const pause = rest(segs, index, content!.chapters[chapter].blocks);
      try {
        const c = await clip({ doc: doc.id, voice: toned(segs[index], voice), text, pause, lang: doc.lang, to: shownIn(doc), priority: n, signal });
        // Where the voice may have to change, that is looked at between one sentence and the next.
        const same = !(standIn && segs[index].block !== from) && !(doc.saved && !sameVoice(voice, doc.saved.voice));
        // The other player may still be ending the previous one.
        const key = keyOf(doc.id, chapter, segs[index], voice);
        if (first && same) setTimeout(() => mine === run && !signal.aborted && hold(key, text, pause, c), 350);
        first = false;
      } catch (e) {
        // Find out now whether the server is gone: when these sentences run out, the other voice takes over without a silence.
        if (!signal.aborted && e instanceof ServerError && e.problem === 'unreachable') void refreshServer();
        return; // It will be requested again, with its retries, when its turn comes.
      }
    }
  })();
}

function speakDevice(text: string, voice: VoiceRef, mine: number) {
  const u = new SpeechSynthesisUtterance(text);
  const v = speechSynthesis.getVoices().find((x) => x.voiceURI === voice.id);
  if (v) u.voice = v;
  u.lang = v?.lang ?? player.get().doc?.lang ?? 'en';
  u.rate = settings.get().rate;
  u.volume = settings.get().volume;
  u.onboundary = (e) => {
    if (mine === run && utter) utter.char = e.charIndex;
  };
  // Some browsers accept the sentence and never say it.
  const mute = setTimeout(() => mine === run && player.get().playing && fail('device'), 8000);
  u.onstart = () => {
    clearTimeout(mute);
    if (mine === run && utter) utter.started = Date.now();
  };
  u.onend = () => {
    clearTimeout(mute);
    if (mine !== run) return;
    utter = null;
    if (player.get().playing) void step(1, true);
  };
  u.onerror = (e) => {
    clearTimeout(mute);
    if (mine === run && e.error !== 'interrupted' && e.error !== 'canceled') fail('device');
  };
  utter = { started: Date.now(), rate: u.rate, char: -1 };
  // It cannot begin in the middle.
  start = null;
  loaded = { key: '', words: wordTimeline(player.get().segments[player.get().index].text), spoken: text, pause: 0 };
  speechSynthesis.cancel();
  // Some browsers lose what they are told right after being silenced.
  if (Date.now() - silenced < 200) setTimeout(() => mine === run && player.get().playing && speechSynthesis.speak(u), 90);
  else speechSynthesis.speak(u);
  player.set({ waiting: false });
  session();
}

/** Word being spoken, as a character range inside the current sentence. */
export function currentWord(): { from: number; to: number } | null {
  if (!loaded || !player.get().playing) return null;
  const w = loaded.words;
  if (!w.length) return null;
  let f: number;
  if (utter && utter.char >= 0) {
    // Most voices say which word they are on.
    const at = (utter.char / Math.max(1, loaded.spoken.length)) * w[w.length - 1].to;
    return w.findLast((x) => x.from <= at + 1) ?? w[0];
  }
  if (utter) f = Math.min(1, ((Date.now() - utter.started) / 1000) * utter.rate * (CPS / Math.max(1, loaded.spoken.length)));
  else {
    const d = (audio?.duration ?? 0) - loaded.pause;
    if (!(d > 0) || !audio || audio.src !== url) return null;
    // Clips start and end with a short silence.
    const lead = Math.min(0.08, d * 0.05);
    f = (audio.currentTime - lead) / Math.max(0.1, d - lead * 2.2);
  }
  if (f < 0) return null;
  let lo = 0;
  while (lo + 1 < w.length && w[lo + 1].t0 <= f) lo++;
  return w[lo];
}

/** The skips and the sleep timer must not depend on the screen being on. */
export function setSleep(v: number | 'chapter' | null) {
  player.set({ sleep: typeof v === 'number' ? Date.now() + v * 60000 : v });
}

export function setRate(rate: number) {
  const r = Math.round(Math.max(0.5, Math.min(3, rate)) * 20) / 20;
  settings.set({ rate: r });
  if (audio) audio.defaultPlaybackRate = audio.playbackRate = r;
  if (utter && player.get().playing) void speak();
  session();
}

export async function setVoice(v: VoiceRef, onlyDoc: boolean) {
  const { doc, playing } = player.get();
  if (doc && onlyDoc) await patchDoc(doc.id, isTurned(doc) ? { tongue: { ...doc.tongue!, voice: v } } : { voice: v });
  else {
    settings.set((s) => ({ voices: { ...s.voices, [doc?.lang ?? v.lang.split('-')[0]]: v } }));
    if (doc?.voice) await patchDoc(doc.id, isTurned(doc) ? { tongue: { ...doc.tongue!, voice: undefined } } : { voice: undefined });
  }
  halt();
  player.set({ voice: v, standIn: false, problem: null });
  await tellWith(v);
  if (playing) void play();
}

export async function patchDoc(id: string, patch: Partial<DocMeta>) {
  const cur = library.get().docs.find((d) => d.id === id);
  if (!cur) return;
  const open = player.get().doc?.id === id;
  const speaks = !!patch.lang && patch.lang !== cur.lang && !isTurned(cur);
  let fresh: DocContent | undefined;
  if (speaks) {
    // Each language divides the sentences in its own way. The place is the same one.
    const s = player.get();
    const content = open ? s.content : await contentOf(cur);
    // The characters are only of books in Spanish.
    fresh = await contentOf({ ...cur, lang: patch.lang! });
    const chapter = open ? s.chapter : cur.position.chapter;
    const was = content?.chapters[chapter] && (open ? s.segments[s.index] : segmentsOf(cur, content, chapter)[cur.position.segment]);
    if (was) patch = { ...patch, position: { chapter, segment: segmentAt(segmentsOf({ ...cur, lang: patch.lang! }, fresh!, chapter), was) }, within: undefined };
  }
  const next = { ...(library.get().docs.find((d) => d.id === id) ?? cur), ...patch };
  library.set((l) => ({ docs: l.docs.map((d) => (d.id === id ? next : d)) }));
  if (open) {
    player.set((p) => ({ doc: faceOf(next, p.content) }));
    if (speaks) {
      const { chapter, playing } = player.get();
      const content = fresh ?? player.get().content!;
      halt();
      player.set({ content, segments: segmentsOf(next, content, chapter), index: patch.position?.segment ?? 0, voice: voiceOf(next), standIn: false, problem: null });
      if (playing) void play();
      else prepare();
    }
  }
  await putDoc(next);
}

// Reading a translation

/** The one of the open document goes on arriving while it is read. */
function bring() {
  const { doc } = player.get();
  const to = doc && shownIn(doc);
  if (!to) return;
  void isWhole(doc.id, to).then((all) => {
    const { doc: now, chapter, segments, index } = player.get();
    const own = library.get().docs.find((d) => d.id === doc.id);
    if (all || !own || now?.id !== doc.id || shownIn(now) !== to) return;
    const at: [number, number] = [chapter, segments[index]?.block ?? 0];
    for (const why of own.tongue?.whole ? (['read', 'whole'] as const) : (['read'] as const)) void follow(own, to, at, why).catch(() => {});
  });
}

/** The voice has got to what is not translated yet. It goes on by itself as soon as it is. */
function untranslated() {
  const { doc } = player.get();
  const { state, problem } = (doc && turningOf(doc.id, shownIn(doc))) ?? {};
  loaded = null;
  forget();
  if (state === 'failed' || state === 'off') {
    fail(problem ?? 'failed');
    return bring();
  }
  player.set({ waiting: true });
  bring();
  session();
}

arrived.subscribe(() => {
  const { id, to, blocks } = arrived.get();
  const { doc, content, chapter, segments, index, playing, waiting } = player.get();
  if (!doc || !content || doc.id !== id || doc.tongue?.to !== to || !doc.tongue.on) return;
  const chapters = [...content.chapters];
  for (const n of new Set(blocks.map((b) => b[0]))) {
    if (!chapters[n]) continue;
    const got = new Map(blocks.filter((b) => b[0] === n).map((b) => [b[1], b[2]]));
    chapters[n] = {
      title: got.get(-1) ?? chapters[n].title,
      blocks: chapters[n].blocks.map((b, i) => {
        const text = got.get(i);
        if (text === undefined || !b.raw) return b;
        const { raw: _, lines, ...rest } = b;
        const by = text.length / Math.max(1, b.text.length);
        return { ...rest, text, ...(lines && { lines: lines.map((l) => ({ ...l, from: Math.floor(l.from * by), to: Math.ceil(l.to * by) })) }) };
      }),
    };
  }
  const next = { ...content, chapters };
  const own = library.get().docs.find((d) => d.id === id) ?? doc;
  const wasRaw = isRaw(content, chapter, segments[index]);
  const face = faceOf(own, next);
  const here = segmentsOf(face, next, chapter);
  const s = segments[index];
  // The paragraph where the reading is, if it has just been translated, is read from the sentence that is as far into it.
  const size = (c: DocContent) => Math.max(1, c.chapters[chapter]?.blocks[s?.block ?? 0]?.text.length ?? 1);
  const moved = s && wasRaw && !isRaw(next, chapter, s) && closest(here.filter((x) => x.block === s.block), (s.from / size(content)) * size(next));
  const at = s && segmentAt(here, moved || s);
  player.set({ doc: face, content: next, segments: here, index: at ?? 0 });
  void savePosition();
  // Its notes may have come as well.
  if (blocks.some((b) => b[1] >= FOOT)) void refoot(id);
  if (!wasRaw || isRaw(next, chapter, here[at ?? 0])) return;
  if (playing && waiting) void speak();
  else if (!playing) prepare(0);
});
translating.subscribe(() => {
  const { doc, content, chapter, segments, index, playing, waiting } = player.get();
  const { state, problem } = (doc && turningOf(doc.id, shownIn(doc))) ?? {};
  if (playing && waiting && state === 'failed' && isRaw(content, chapter, segments[index])) fail(problem ?? 'failed');
});

let turning = 0;
/** Shows a document in another language, or in its own with null. The reading stays at the same sentence. */
export async function turnTo(id: string, to: string | null, how?: How) {
  const mine = ++turning;
  const known = library.get().docs.find((d) => d.id === id);
  if (!known) return;
  const [content, shut] = await Promise.all([contentOf(turned(known, to ?? undefined)), player.get().doc?.id === id ? undefined : contentOf(known)]);
  // The person may have gone on meanwhile: to another sentence, another book or another language.
  const own = library.get().docs.find((d) => d.id === id);
  if (!own || !content || mine !== turning) return;
  const s = player.get();
  const open = s.doc?.id === id;
  const { playing } = s;
  const before = open ? s.content : shut;
  if (!before) return;
  const was = open ? s.doc! : faceOf(own, before);
  const chapter = Math.min(open ? s.chapter : own.position.chapter, before.chapters.length - 1);
  const seg = segmentsOf(was, before, chapter)[open ? s.index : seat(own, before).segment];
  const place = stamp({ chapter, ...(seg ? placeAt(seg) : { block: 0, from: 0 }) }, before, was);
  if (own.tongue) unfollow(id, own.tongue.to, 'read');
  const next = turned(own, to ?? undefined);
  if (how && next.tongue) next.tongue.how = how;
  const face = faceOf(next, content);
  const segments = segmentsOf(face, content, chapter);
  const index = Math.max(0, segmentAt(segments, into(place, content, face)));
  const s2 = segments[index];
  const done: DocMeta = { ...next, position: { chapter, segment: index }, within: undefined, spot: (to || content.cast || content.feet) && s2 ? stamp({ chapter, ...placeAt(s2) }, content, face) : undefined };
  library.set((l) => ({ docs: l.docs.map((d) => (d.id === id ? done : d)) }));
  if (open) {
    halt();
    const doc = faceOf(done, content);
    player.set({ doc, content, chapter, segments, index, voice: voiceOf(doc) ?? standInVoice(doc.lang), standIn: false, problem: null });
    bring();
    if (playing) void play();
    else prepare();
  }
  await putDoc(done);
}

// With a voice for each character

/** The same text with other voices, or divided in another way because of them. The reading stays where it is. */
function recast(next: DocContent) {
  const { doc, chapter, segments, index, playing } = player.get();
  if (!doc) return;
  const here = segmentsOf(doc, next, chapter);
  const same = here.length === segments.length && here.every((s, i) => s.block === segments[i].block && s.from === segments[i].from && s.to === segments[i].to);
  const s = segments[index];
  const { voice } = player.get();
  const by = s && voice && toned(s, voice).id;
  player.set({ content: next, segments: here, index: same || !s ? index : segmentAt(here, s) });
  // While it is being analysed with nobody listening, a small graphics card is for the analysis.
  const busy = !!next.cast && !next.cast.done && !next.cast.paused;
  if (!same) {
    halt();
    void savePosition(true);
    if (playing) void play();
    else if (!busy) prepare();
  } else if (!playing) void (busy || prepare());
  else if (loaded) {
    // The sentence that is sounding ends as it began. The following ones may be of someone else.
    ahead.abort();
    forget();
    prefetch(run);
  } else if (voice && here[index] && toned(here[index], voice).id !== by) {
    // It had been asked for with another voice, and has not arrived yet.
    void speak();
  }
}

/** Does something that divides the sentences of a document in another way. Closed, its place has to be found again. */
export async function reseat(id: string, to: string | undefined, how: () => Promise<unknown>) {
  const placeOf = async () => {
    const own = library.get().docs.find((d) => d.id === id);
    if (!own || shownIn(own) !== to || player.get().doc?.id === id) return null;
    const content = await contentOf(own);
    return content && { own, content, segs: segmentsOf(faceOf(own, content), content, own.position.chapter) };
  };
  const was = await placeOf();
  const s = was?.segs[seat(was.own, was.content).segment];
  await how();
  const now = s && (await placeOf());
  if (!now) return;
  const { chapter } = now.own.position;
  await patchDoc(id, { position: { chapter, segment: segmentAt(now.segs, s) }, within: undefined, spot: stamp({ chapter, ...placeAt(s) }, now.content, now.own) });
}

changed.subscribe(() => {
  const { cast } = changed.get();
  const { doc, content } = player.get();
  if (!cast || !doc || !content || cast.key !== castKey(doc.id, shownIn(doc))) return;
  if (cast.on && mayCast(doc.lang)) recast(dress(content, cast));
  else if (content.cast) recast(undress(content));
});

// With its footnotes

/** The notes, or how they are read, have changed. The reading stays where it is. */
export async function refoot(id = player.get().doc?.id) {
  const own = library.get().docs.find((d) => d.id === id);
  if (!own || player.get().doc?.id !== id) return;
  const next = await contentOf(own);
  const { doc, content } = player.get();
  if (!next || !content || !doc || doc.id !== id || shownIn(doc) !== shownIn(own)) return;
  recast(next);
  void savePosition(true);
}

let feet: { id: string; feet: ReturnType<typeof feetOf> } | undefined;
function lookFeet() {
  const { doc, content } = player.get();
  const d = doc && content && library.get().docs.find((x) => x.id === doc.id);
  if (!d) return void (feet = undefined);
  const now = { id: d.id, feet: feetOf(d) };
  const was = feet;
  if (was?.id === now.id && sameFeet(was.feet, now.feet)) return;
  feet = now;
  if (was?.id === now.id) void refoot(d.id);
}
export function watchFeet() {
  for (const s of [player, settings, library]) s.subscribe(lookFeet);
}

/** Whoever has no voice yet gets one. Which there are depends on the server and on the engine of the narrator. */
function castVoices() {
  const { doc, content, voice, standIn } = player.get();
  const { cast: list, state } = status.get();
  const main = standIn && doc ? voiceOf(doc) : voice;
  if (!content?.cast || !main || state !== 'online' || fill(content.cast, main, list) === content.cast) return;
  void change(content.cast.key, (c) => c && fill(c, main, list)).catch(() => {});
}
status.subscribe(castVoices);
player.subscribe(castVoices);

/** A narrator has been chosen. When a character tells the story, that is their voice too. */
async function tellWith(v: VoiceRef) {
  const { cast } = player.get().content ?? {};
  if (!cast || cast.narrator === null || cast.narrator === NARRATOR || v.source === 'device') return;
  // Back to the one of the download, everyone has the voice they have in it.
  const { doc } = player.get();
  const saved = doc?.saved && doc.saved.to === shownIn(doc) && sameVoice(doc.saved.voice, v) ? doc.saved.voices : undefined;
  await change(cast.key, (c) => (!c || c.narrator === null ? c : saved?.[c.narrator]?.id === v.id ? { ...c, voices: { ...c.voices, [v.engine]: saved } } : give(c, v.engine, c.narrator, v.id)));
}

let art: { id: string; src: string } | null = null;
export function setArtwork(id: string, src: string) {
  art = { id, src };
  session();
}

/** From the bar on the lock screen: seconds of the whole document. */
function seekTo(s = 0) {
  const { doc, content } = player.get();
  if (!doc || !content) return;
  const to = locate(doc, content, Math.min(0.9999, Math.max(0, (s * CPS) / doc.chars)));
  goTo(to.chapter, to.segment);
}

const ACTIONS: Record<string, (at?: number) => void> = {
  seek: seekTo,
  play: () => void play(),
  pause,
  previous: () => stepBlock(-1),
  next: () => stepBlock(1),
  back: () => void step(-1),
  forward: () => void step(1),
};

let handlers = false;
let sentArt = '';
/** Lock screen, headphones and car controls. */
function session() {
  if (isNative) return nativeSession();
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const { doc, content, chapter, playing, index, segments } = player.get();
  if (!doc || !content) {
    ms.metadata = null;
    ms.playbackState = 'none';
    return;
  }
  if (!handlers) {
    handlers = true;
    const names: [MediaSessionAction, string][] = [['play', 'play'], ['pause', 'pause'], ['stop', 'pause'], ['previoustrack', 'previous'], ['nexttrack', 'next'], ['seekbackward', 'back'], ['seekforward', 'forward'], ['seekto', 'seek']];
    for (const [a, f] of names) {
      try {
        ms.setActionHandler(a, (e) => ACTIONS[f](e.seekTime));
      } catch {
        /* this browser lacks that button */
      }
    }
  }
  const title = content.chapters[chapter]?.title || doc.title;
  if (ms.metadata?.title !== title || ms.metadata.album !== doc.title || (art?.id === doc.id && ms.metadata.artwork[0]?.src !== art.src))
    ms.metadata = new MediaMetadata({
      title,
      artist: doc.author ?? 'Aedo',
      album: doc.title,
      artwork: art?.id === doc.id ? [{ src: art.src }] : [{ src: new URL('icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' }],
    });
  ms.playbackState = playing ? 'playing' : 'paused';
  try {
    const rate = settings.get().rate;
    const duration = doc.chars / CPS;
    ms.setPositionState({ duration, playbackRate: rate, position: Math.min(duration, progressAt(doc, content, chapter, segments[index]) * duration) });
  } catch {
    /* optional */
  }
}

/** The same for the Android app, whose web view has no media session of its own. */
function nativeSession() {
  const { doc, content, chapter, playing, index, segments } = player.get();
  if (!doc || !content) {
    sentArt = '';
    return void native.clear();
  }
  if (!handlers) {
    handlers = true;
    void native.addListener('control', (e) => ACTIONS[e.type]?.(e.at));
  }
  const duration = doc.chars / CPS;
  const chapterName = content.chapters[chapter]?.title;
  const info = {
    title: chapterName || doc.title,
    artist: chapterName ? doc.title : (doc.author ?? 'Aedo'),
    playing,
    duration,
    position: Math.min(duration, progressAt(doc, content, chapter, segments[index]) * duration),
    rate: settings.get().rate,
  };
  const cover = art?.id === doc.id ? art.src : '';
  if (cover === sentArt) return void native.session(info);
  sentArt = cover;
  void (cover ? fetch(cover).then((r) => r.blob()).then(base64) : Promise.resolve(''))
    .catch(() => '')
    .then((data) => native.session({ ...info, playing: player.get().playing, art: data }));
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void savePosition(true));
