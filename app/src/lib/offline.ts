import { castKey, change, fill } from './cast';
import { analyseIn, awaited, casting } from './casting';
import { clip, clipKey, hash, isSaved } from './clips';
import { clearAudio, clipKeys, dropClips, getClip, putClip, putClips, type AudioClip } from './db';
import { update } from './enrich';
import { feetOf, otherVoice, sameFeet, saidOf, voiceIn } from './foot';
import { t } from './i18n';
import { library, toast } from './library';
import { isNative, native } from './native';
import { CPS, locate, progressAt } from './player';
import { rest, segmentBlocks } from './segment';
import { collectBatch, dropBatch, orderBatch, ServerError } from './server';
import { settings } from './settings';
import { refreshServer, resolveVoice, sameVoice, serverOf, status } from './speech';
import { Store } from './store';
import { aborted, contentOf, faceOf, follow, isWhole, lacksNotes, seat, shownIn, translating, turned, turningOf, unfollow } from './tongue';
import type { Block, DocContent, DocMeta, Feet, Saved, ServerConfig, VoiceRef } from './types';

/**
 * Audio downloaded to listen without the server. The person chooses a stretch of a document, and it stays
 * written in its card until it is all here: closing the app, losing the network or restarting the server
 * only delays it. The server makes the audio on its own, so the phone may be asleep meanwhile.
 */

export interface Job {
  /** From 0 to 1. */
  p: number;
  /** Waiting: the server does not answer, or another download goes first. Paused: whoever runs it has stopped the jobs. */
  state: 'making' | 'queued' | 'waiting' | 'paused' | 'translating' | 'casting';
  /** Seconds until it ends, once there is a way to know. */
  left?: number;
}

/** The downloads that are not complete yet. */
export const offline = new Store<{ jobs: Record<string, Job> }>({ jobs: {} });
/** How many sentences the voice may fail to say without giving up on a whole book. */
const tolerated = (n: number) => Math.min(3, Math.floor(n / 100));

const setJob = (id: string, job?: Partial<Job>) =>
  offline.set((s) => {
    const jobs = { ...s.jobs };
    if (job) jobs[id] = { ...(jobs[id] ?? { p: 0, state: 'queued' }), ...job };
    else delete jobs[id];
    return { jobs };
  });

interface Line {
  key: string;
  text: string;
  pause: number;
  chapter: number;
  /** That of the character who says it, or that of the narrator. */
  voice: VoiceRef;
}

const docOf = (id: string) => library.get().docs.find((d) => d.id === id);
/** A document and its text in the language that was downloaded, which may not be the one it is shown in now. */
async function faceIn(d: DocMeta, to?: string, feet?: Feet | null): Promise<{ d: DocMeta; c: DocContent } | null> {
  const it = turned(d, to);
  const c = await contentOf(it, feet);
  return c ? { d: faceOf(it, c), c } : null;
}

/** What has to be said of a document, or of a part of it. */
function lines(d: DocMeta, c: DocContent, voice: VoiceRef, parts?: Saved['parts']): Line[] {
  const { skipCitations, skipUrls, skipParens } = settings.get();
  return c.chapters.flatMap((ch, chapter) => {
    const part = parts ? parts[chapter] : [0, Infinity];
    if (!part) return [];
    const segs = segmentBlocks(ch.blocks, d.lang);
    return segs
      .map((s, i) => ({ text: saidOf(c, s, voice, { skipCitations, skipUrls, skipParens }, d), pause: rest(segs, i, ch.blocks), chapter, i, voice: voiceIn(c, s, voice, d) }))
      .filter((l) => l.text && l.i >= part[0] && l.i < part[1])
      .map((l) => ({ text: l.text, pause: l.pause, chapter, voice: l.voice, key: clipKey(d.id, l.voice, l.text, l.pause, shownIn(d)) }));
  });
}

// What can be chosen

/** From where the reading is, as many seconds of audio as asked for. */
export function stretch(d: DocMeta, c: DocContent, seconds: number): { parts: Saved['parts']; last: number } {
  const from = d.finishedAt ? { chapter: 0, segment: 0 } : seat(d, c);
  // By its place and not by the progress of the card: in a translation the lengths change.
  const start = d.finishedAt ? 0 : progressAt(d, c, from.chapter, segmentBlocks(c.chapters[from.chapter]?.blocks ?? [], d.lang)[from.segment]);
  const end = start + (seconds * CPS) / Math.max(1, d.chars);
  const to = end >= 1 ? { chapter: c.chapters.length - 1, segment: Infinity } : locate(d, c, end);
  const parts: Saved['parts'] = {};
  for (let i = from.chapter; i <= to.chapter; i++) parts[i] = [i === from.chapter ? from.segment : 0, i === to.chapter ? to.segment + 1 : Infinity];
  return { parts, last: to.chapter };
}

export const chapterParts = (chapters: number[]): Saved['parts'] => Object.fromEntries(chapters.map((c) => [c, [0, Infinity] as [number, number]]));

/** What was asked for before, together with what is asked for now. */
export function join(a: Saved['parts'], b: Saved['parts']): Saved['parts'] {
  const out = { ...a };
  for (const [k, [from, to]] of Object.entries(b)) {
    const old = out[Number(k)];
    out[Number(k)] = old ? [Math.min(old[0], from), Math.max(old[1], to)] : [from, to];
  }
  return out;
}

// While a translation arrives its sentences change, and only its paragraphs are settled.
const toBlocks = (parts: Saved['parts'], d: DocMeta, c: DocContent): NonNullable<Saved['blocks']> =>
  Object.fromEntries(
    Object.entries(parts).map(([k, [from, to]]) => {
      const segs = segmentBlocks(c.chapters[Number(k)]?.blocks ?? [], d.lang);
      return [k, [from ? (segs[from]?.block ?? 0) : 0, to < segs.length ? (segs[to - 1]?.block ?? 0) : Infinity]];
    }),
  );
const toParts = (blocks: NonNullable<Saved['blocks']>, d: DocMeta, c: DocContent): Saved['parts'] =>
  Object.fromEntries(
    Object.entries(blocks).map(([k, [from, to]]) => {
      const segs = segmentBlocks(c.chapters[Number(k)]?.blocks ?? [], d.lang);
      const end = segs.findIndex((s) => s.block > to);
      return [k, [from ? Math.max(0, segs.findIndex((s) => s.block >= from)) : 0, end < 0 ? Infinity : end]];
    }),
  );

const alike = (a: Block[], b: Block[], lang: string) => {
  if (a === b) return true;
  const [x, y] = [segmentBlocks(a, lang), segmentBlocks(b, lang)];
  return x.length === y.length && x.every((s, i) => s.block === y[i].block && s.from === y[i].from);
};

/** Of each chapter, how much is downloaded in the language it is shown in: 1 is all of it. */
export async function savedChapters(d: DocMeta): Promise<number[]> {
  const own = docOf(d.id);
  if (own?.saved?.to !== shownIn(d)) return [];
  const face = own?.saved && (await faceIn(own, own.saved.to));
  if (!face || !own?.saved) return [];
  const { c } = face;
  const { kept } = await clipKeys(d.id);
  const [all, here] = [c.chapters.map(() => 0), c.chapters.map(() => 0)];
  for (const l of lines(face.d, c, own.saved.voice)) {
    all[l.chapter]++;
    if (kept.has(l.key)) here[l.chapter]++;
  }
  // A sentence that the voice cannot say does not make it incomplete.
  return all.map((n, i) => (here[i] >= n - Math.min(3, Math.floor(n / 20)) ? 1 : here[i] / n));
}

export function voiceFor(d: DocMeta): VoiceRef | null {
  const v = resolveVoice(d.lang, d.voice);
  return v && v.source !== 'device' ? v : null;
}

// Asking for it, and stopping it

const turns = new Map<string, Promise<unknown>>();
/** What a card asks for is looked at and changed by one at a time: between both there is a wait for the text. */
function alone<T>(id: string, how: () => Promise<T>): Promise<T> {
  const next = (turns.get(id) ?? Promise.resolve()).then(how, how);
  const end = next.then(() => {}, () => {}).then(() => void (turns.get(id) === end && turns.delete(id)));
  turns.set(id, end);
  return next;
}

/** `seen`: the text on which the parts were chosen, if it was still being translated. */
export const download = (id: string, parts: Saved['parts'], voice: VoiceRef, seen?: DocContent) => alone(id, () => order(id, parts, voice, seen));

async function order(id: string, parts: Saved['parts'], voice: VoiceRef, seen?: DocContent) {
  const d = docOf(id);
  const to = d && shownIn(d);
  // Before reading it: the last paragraph may arrive in between.
  const settled = !to || (await isWhole(id, to));
  const face = d && (await faceIn(d, to));
  if (!d || !face) return;
  // The browser may otherwise throw it away when the phone runs out of room.
  void navigator.storage?.persist?.().catch(() => false);
  if (isNative) void native.controls().catch(() => {});
  const old = d.saved && sameVoice(d.saved.voice, voice) && d.saved.to === to ? d.saved : undefined;
  if (d.saved && !old) forget(id);
  // Asked for more while it was at it: it starts over, knowing everything it has to bring.
  else if (now?.id === id) now.ctl.abort();
  // Chosen on a text whose sentences are no longer these: it was being translated, or its characters were not known.
  const other = !!seen && Object.keys(parts).some((k) => !alike(seen.chapters[Number(k)]?.blocks ?? [], face.c.chapters[Number(k)]?.blocks ?? [], face.d.lang));
  const asked = toBlocks(parts, face.d, other ? seen! : face.c);
  const blocks = settled ? undefined : join(old?.blocks ?? (old ? toBlocks(old.parts, face.d, face.c) : {}), asked);
  const fresh = other ? toParts(asked, face.d, face.c) : parts;
  const all = blocks ? toParts(blocks, face.d, face.c) : old ? join(old.blocks ? toParts(old.blocks, face.d, face.c) : old.parts, fresh) : fresh;
  const total = lines(face.d, face.c, voice, all).length;
  // What another voice left here takes up room until this one is whole. The document keeps this voice: another one would not find its audio.
  await update(id, (x) => ({ ...(to ? { tongue: { ...x.tongue!, voice } } : { voice }), saved: { to, blocks, voices: old?.voices, feet: feetOf(face.d), foot: old?.foot, voice, parts: all, total, have: old?.have ?? 0, seconds: x.saved?.seconds ?? 0, size: x.saved?.size ?? 0, at: old && !old.done ? old.at : Date.now() } }));
  void resume();
}

export const downloadAll = (id: string) => {
  const d = docOf(id);
  const voice = d && voiceFor(faceOf(d));
  if (d && voice) return download(id, chapterParts(d.chapterOffsets.map((_, i) => i)), voice);
  toast(t('noVoiceYet'), 'error');
};

/** Tries again after a problem that needed the person. */
export async function retry(id: string) {
  await update(id, (d) => ({ saved: d.saved && { ...d.saved, why: undefined, detail: undefined } }));
  void resume();
}

/** What is already here stays. */
export function stopDownload(id: string) {
  forget(id);
  return alone(id, () => stopped(id));
}
async function stopped(id: string) {
  const d = docOf(id);
  if (!d?.saved) return;
  forget(id);
  if (!d.saved.have) return removeDownload(id);
  const noted = update(id, (x) => ({ saved: x.saved && { ...x.saved, why: undefined, detail: undefined, done: true } }));
  const [face] = await Promise.all([faceIn(d, d.saved.to), noted]);
  const { kept } = await clipKeys(id);
  const parts: Saved['parts'] = {};
  // The card says what there is, not what was wanted.
  for (const k of Object.keys(d.saved.parts).map(Number)) {
    const has = face ? lines(face.d, face.c, d.saved.voice, { [k]: d.saved.parts[k] }).filter((l) => kept.has(l.key)).length : 0;
    if (has) parts[k] = d.saved.parts[k];
  }
  await update(id, (x) => ({ saved: x.saved && { ...x.saved, parts, total: x.saved.have } }));
}

export async function removeDownload(id: string) {
  forget(id);
  await update(id, () => ({ saved: undefined }));
  await clearAudio(id);
}

/** Neither this device nor the server go on with it. */
export function forget(id: string) {
  const saved = docOf(id)?.saved;
  const s = saved && serverOf(saved.voice);
  if (s?.kind === 'aedo' && !saved!.done) void dropBatch(s, id).catch(() => {});
  if (now?.id === id) now.ctl.abort();
  setJob(id);
}

// Doing it

let now: { id: string; ctl: AbortController } | null = null;
let working: Promise<void> | null = null;
let later: ReturnType<typeof setTimeout> | undefined;

const pending = () =>
  library
    .get()
    .docs.filter((d) => d.saved && !d.saved.done && !d.saved.why)
    .sort((a, b) => a.saved!.at - b.saved!.at);

/** Goes on with whatever was left halfway, one document after another. */
export function resume(): Promise<void> {
  for (const d of pending()) if (now?.id !== d.id) setJob(d.id, { p: d.saved!.have / Math.max(1, d.saved!.total), state: offline.get().jobs[d.id]?.state ?? 'queued' });
  return (working ??= (async () => {
    clearTimeout(later);
    // With nothing to do it would end before being noted down, and look busy for ever.
    await null;
    try {
      for (let d = pending()[0]; d; d = pending()[0]) {
        if (!(await attempt(d))) return wait();
        misses = 0;
      }
      if (isNative) void native.download({ on: false }).catch(() => {});
    } finally {
      working = null;
    }
  })());
}

/** The server is out of reach. Coming back to the app looks for it at once; meanwhile, now and then. */
function wait() {
  for (const d of pending()) setJob(d.id, { state: 'waiting', left: undefined });
  clearTimeout(later);
  // A change of network lasts a moment. After that there is no hurry.
  later = setTimeout(() => void (pending().length && refreshServer().then(() => (status.get().state === 'online' ? resume() : wait()))), misses++ < 8 ? 10000 : 120000);
  if (isNative && misses > 8) void native.download({ on: false }).catch(() => {});
}
let misses = 0;

let was = status.get().state;
status.subscribe(() => {
  const { state } = status.get();
  if (state === was) return;
  was = state;
  if (state !== 'online' || !library.get().loaded) return;
  // Linked again, perhaps.
  for (const d of library.get().docs) if (d.saved?.why === 'auth') void update(d.id, (x) => ({ saved: x.saved && { ...x.saved, why: undefined } }));
  if (pending().length) void resume();
});

/** Reading other things aloud changes the sentences, and the download follows. */
const spokenWith = () => {
  const { skipCitations, skipUrls, skipParens } = settings.get();
  return String([skipCitations, skipUrls, skipParens]);
};
let before = spokenWith();
settings.subscribe(() => {
  if (spokenWith() === before) return;
  before = spokenWith();
  for (const d of library.get().docs) {
    if (!d.saved) continue;
    if (now?.id === d.id) now.ctl.abort();
    void update(d.id, (x) => ({ saved: x.saved && { ...x.saved, done: undefined } }));
  }
  if (pending().length) void resume();
});

/** The notes of a document, or how they are read, have changed since its audio was asked for: its sentences are others. */
async function refoot(id: string) {
  const d = docOf(id);
  const { saved } = d ?? {};
  if (!d || !saved) return;
  const feet = feetOf(turned(d, saved.to));
  if (sameFeet(saved.feet, feet)) return;
  const [was, now_] = await Promise.all([faceIn(d, saved.to, saved.feet ?? null), faceIn(d, saved.to, feet)]);
  if (!was || !now_) return;
  const says = (f: typeof was, foot?: string) => lines({ ...f.d, saved: { ...saved, foot } }, f.c, saved.voice).map((l) => l.key).join();
  // Those that have just been found are still to be translated, and until then they are not among its sentences.
  const lacks = !!saved.to && feet.mode !== 'off' && (await lacksNotes(id, saved.to));
  const same = !lacks && says(was, saved.foot) === says(now_);
  const blocks = saved.blocks ?? toBlocks(saved.parts, was.d, was.c);
  await update(id, (x) => ({ saved: x.saved && { ...x.saved, feet, foot: undefined, ...(saved.blocks ? {} : { parts: toParts(blocks, now_.d, now_.c) }), ...(lacks && { blocks }), ...(!same && { done: undefined, why: undefined, detail: undefined }) } }));
  if (same) return;
  if (now?.id === id) now.ctl.abort();
  void resume();
}
const asked = new Set<string>();
/** One at a time for each document, and only for those where there is something to look at. */
function lookFeet() {
  for (const d of library.get().docs) {
    if (!d.saved || asked.has(d.id) || sameFeet(d.saved.feet, feetOf(turned(d, d.saved.to)))) continue;
    asked.add(d.id);
    void alone(d.id, () => refoot(d.id)).catch(() => {}).finally(() => {
      asked.delete(d.id);
      const x = docOf(d.id);
      if (x?.saved && x !== d) lookFeet();
    });
  }
}
/** What was left to download goes on, and from now on it follows how the notes are read. */
export function startSaved() {
  for (const s of [settings, library]) s.subscribe(lookFeet);
  lookFeet();
  void resume();
}

/** False when it has to be tried later. */
async function attempt(d: DocMeta): Promise<boolean> {
  const id = d.id;
  const ctl = new AbortController();
  now = { id, ctl };
  setJob(id, { state: 'making', left: undefined });
  const before = d.saved!;
  try {
    if (status.get().state !== 'online') await refreshServer();
    // The same narrator in the server that answers today is just as good.
    const ref = resolveVoice(before.to ?? d.lang, before.voice);
    if (status.get().state !== 'online') throw new ServerError(status.get().problem ?? 'unreachable');
    const server = sameVoice(ref, before.voice) ? serverOf(ref!) : null;
    if (!server) throw new ServerError('failed', t('voiceGone', { v: before.voice.name }));
    if (before.to && !(await isWhole(id, before.to))) await translateFirst(d, before.to, ctl.signal);
    if (ctl.signal.aborted) return true;
    if (await awaited(id, before.to)) await castFirst(d, before.to, ctl.signal);
    if (ctl.signal.aborted) return true;
    const cast = await change(castKey(id, before.to), (c) => c && fill(c, before.voice, status.get().cast));
    if (ctl.signal.aborted) return true;
    /** Another download may have taken its place while something was being waited for. */
    const mine = (how: (s: Saved) => Partial<Saved>) => update(id, (x) => (!ctl.signal.aborted && x.saved && x.saved.to === before.to && sameVoice(x.saved.voice, before.voice) ? { saved: { ...x.saved, ...how(x.saved) } } : {}));
    if (cast) await mine((s) => ({ voices: s.voices ?? cast.voices[before.voice.engine] }));
    // And that of the notes, which depends on the narrators there are today.
    await mine((s) => ({ foot: s.foot ?? otherVoice(before.voice, s.feet?.voice) }));
    await alone(id, async () => {
      const face = before.blocks && !ctl.signal.aborted && (await faceIn(d, before.to));
      if (face) await mine((s) => (s.blocks ? { parts: toParts(s.blocks, face.d, face.c), blocks: undefined } : {}));
    });
    if (ctl.signal.aborted) return true;
    await fetchAll(id, server, { ...before.voice, source: server.id }, ctl.signal);
    if (ctl.signal.aborted) return true;
    const done = docOf(id);
    if (!done?.saved) return true;
    if (!done.saved.done) return true; // more was asked for meanwhile
    setJob(id);
    toast(t('downloaded', { t: done.title }));
    if (isNative && document.visibilityState === 'hidden') void native.downloaded({ title: done.title, text: t('downloadedShort') }).catch(() => {});
    return true;
  } catch (e) {
    if (ctl.signal.aborted || !docOf(id)?.saved) return true;
    const problem = (e as Error).name === 'QuotaExceededError' ? 'storage' : e instanceof ServerError ? e.problem : 'failed';
    if (problem === 'unreachable' || problem === 'busy') return false;
    await update(id, (x) => ({ saved: x.saved && { ...x.saved, why: problem, detail: e instanceof ServerError && problem === 'failed' && !/^HTTP|^failed$/.test(e.message) ? e.message : undefined } }));
    setJob(id);
    toast(t('downloadStopped', { t: d.title }), 'error');
    return true;
  } finally {
    now = null;
  }
}

/** The audio of a translation needs all of it: the order of a sentence depends on those around it. */
async function translateFirst(d: DocMeta, to: string, signal: AbortSignal) {
  const say = () => {
    const now = turningOf(d.id, to);
    if (now) setJob(d.id, { state: now.state === 'off' ? 'waiting' : now.state === 'paused' ? 'paused' : 'translating', p: now.total ? now.done / now.total : 0, left: now.left });
  };
  if (signal.aborted) return;
  const off = translating.subscribe(say);
  setJob(d.id, { state: 'translating', p: 0, left: undefined });
  try {
    await Promise.race([follow(d, to, [d.position.chapter, 0], 'save'), aborted(signal)]);
  } finally {
    off();
    unfollow(d.id, to, 'save');
  }
  if (signal.aborted) return;
  setJob(d.id, { state: 'making', p: 0 });
}

/** Who says each thing has to be known before it is said. If it cannot be, the person decides: to try again, or to leave it. */
async function castFirst(d: DocMeta, to: string | undefined, signal: AbortSignal) {
  const say = () => {
    const now = casting.get()[castKey(d.id, to)];
    if (now) setJob(d.id, { state: now.state === 'off' ? 'waiting' : now.state === 'paused' ? 'paused' : 'casting', p: now.total ? now.done / now.total : 0, left: now.left });
  };
  const off = casting.subscribe(say);
  setJob(d.id, { state: 'casting', p: 0, left: undefined });
  try {
    await Promise.race([analyseIn(d.id, to), aborted(signal)]);
  } finally {
    off();
  }
  if (!signal.aborted) setJob(d.id, { state: 'making', p: 0 });
}

/** Something changes the sentences of a document, or the voices that say them: its download goes after them. */
export const follows = (id: string, to: string | undefined, how: () => Promise<unknown>, anyway = false) => alone(id, () => after(id, to, how, anyway));

/** `anyway`: it had been changing little by little before this. */
async function after(id: string, to: string | undefined, how: () => Promise<unknown>, anyway: boolean) {
  const d = docOf(id);
  if (!d?.saved || d.saved.to !== to) return void (await how());
  const face = d.saved.blocks ? null : await faceIn(d, to);
  const blocks = d.saved.blocks ?? (face ? toBlocks(d.saved.parts, face.d, face.c) : undefined);
  await how();
  // Often nothing of what it says changes: it is not made again, nor looked at.
  const x = docOf(id);
  const next = face && x?.saved?.done ? await faceIn(x, to) : null;
  const says = (f: { d: DocMeta; c: DocContent }, voices: Saved['voices']) => lines({ ...f.d, saved: { ...d.saved!, voices } }, f.c, d.saved!.voice).map((l) => l.key).join();
  if (!anyway && face && next && says(face, d.saved.voices) === says(next, undefined)) return;
  await update(id, (x) => ({ saved: x.saved && { ...x.saved, blocks, voices: undefined, done: undefined, why: undefined, detail: undefined } }));
  if (now?.id === id) now.ctl.abort();
  void resume();
}

/** Everything the card asks for that is not here yet. */
async function fetchAll(id: string, server: ServerConfig, voice: VoiceRef, signal: AbortSignal) {
  const own = docOf(id);
  const face = own?.saved && (await faceIn(own, own.saved.to));
  if (!face) throw new ServerError('failed');
  const { c } = face;
  const { lang } = face.d;
  const bad = new Set<string>();
  for (;;) {
    const d = docOf(id);
    if (!d?.saved || signal.aborted) return;
    const wanted = lines({ ...turned(d, d.saved.to), lang }, c, voice, d.saved.parts);
    // What is about to be heard goes first.
    const from = d.finishedAt ? 0 : d.position.chapter;
    const list = [...wanted.filter((l) => l.chapter >= from), ...wanted.filter((l) => l.chapter < from)];
    const { all, kept } = await clipKeys(id);
    // Heard before: from now on, the automatic clean-up leaves it alone.
    let { seconds, size } = { seconds: 0, size: 0 };
    for (const l of new Map(list.filter((x) => all.has(x.key) && !kept.has(x.key)).map((x) => [x.key, x])).values()) {
      const old = await getClip(l.key);
      if (!old) continue;
      await putClip({ ...old, keep: 1 });
      seconds += old.duration;
      size += old.size;
      kept.add(l.key);
    }
    const missing = [...new Map(list.filter((l) => !kept.has(l.key) && !bad.has(l.key)).map((l) => [l.key, l])).values()];
    const count = async (more: { seconds: number; size: number }) => {
      const saved = docOf(id)?.saved;
      if (!saved || !sameVoice(saved.voice, voice)) return;
      const numbers = signal.aborted ? {} : { total: wanted.length, have: wanted.filter((l) => kept.has(l.key)).length };
      await update(id, () => ({ saved: { ...saved, ...numbers, seconds: saved.seconds + more.seconds, size: saved.size + more.size } }));
    };
    await count({ seconds, size });
    if (!missing.length) {
      if (bad.size > tolerated(wanted.length)) throw new ServerError('failed', t('voiceFails', { n: bad.size }));
      // The audio of another voice, or of a stretch that is no longer wanted, only takes up room.
      const useful = new Set(wanted.map((l) => l.key));
      const gone = await dropClips([...kept].filter((k) => !useful.has(k)));
      if (signal.aborted) return;
      return void (await update(id, (x) => ({ saved: x.saved && { ...x.saved, seconds: Math.max(0, x.saved.seconds - gone.seconds), size: Math.max(0, x.saved.size - gone.size), done: true } })));
    }
    const progress = (left?: number, paused?: boolean) => {
      const p = kept.size && wanted.length ? wanted.filter((l) => kept.has(l.key)).length / wanted.length : 0;
      setJob(id, { p, state: paused ? 'paused' : 'making', left: paused ? undefined : left });
      if (isNative) void native.download({ on: true, title: t('downloadingT', { t: d.title }), percent: Math.round(p * 100) }).catch(() => {});
    };
    progress();
    const store = async (clips: AudioClip[]) => {
      await putClips(clips);
      for (const x of clips) kept.add(x.key);
      await count({ seconds: clips.reduce((n, x) => n + x.duration, 0), size: clips.reduce((n, x) => n + x.size, 0) });
    };
    if (server.kind === 'aedo' && status.get().info?.batch) await viaBatch(id, server, voice, lang, c.cast || c.feet ? hash(wanted.map((l) => l.key).join()) : '', missing, bad, store, progress, signal);
    else await oneByOne(id, lang, missing, bad, store, progress, signal);
  }
}

type Store_ = (clips: AudioClip[]) => Promise<void>;

/** The server makes all of it on its own, and here it is only collected. */
async function viaBatch(id: string, server: ServerConfig, voice: VoiceRef, lang: string, stamp: string, missing: Line[], bad: Set<string>, store: Store_, progress: (left?: number, paused?: boolean) => void, signal: AbortSignal) {
  // With several voices, an order for other ones is another order.
  const mark = `${voice.engine}|${voice.id}|${lang}${stamp && `|${stamp}`}`;
  const wanted = new Map(missing.map((l) => [l.key, l]));
  let at = 0;
  let ordered = 0;
  let first: { ready: number; at: number } | null = null;
  while (!signal.aborted) {
    const b = await collectBatch(server, id, at, signal);
    if (!b || b.tag !== mark) {
      // It never knew of it, or it was restarted: the text is not kept there.
      if (++ordered > 3) throw new ServerError('unreachable');
      await orderBatch(server, id, { tag: mark, engine: voice.engine, voice: voice.id, lang, lines: missing.filter((l) => wanted.has(l.key)).map((l) => (l.voice.id === voice.id ? [l.key, l.text, l.pause] : [l.key, l.text, l.pause, l.voice.id])) }, signal);
      at = 0;
      first = null;
      continue;
    }
    if (signal.aborted) return;
    const clips: AudioClip[] = [];
    for (const x of b.clips) {
      const l = wanted.get(x.key);
      if (!l) continue;
      wanted.delete(x.key);
      if (x.data) clips.push({ key: x.key, doc: id, data: x.data, mime: 'audio/mpeg', duration: x.seconds, pause: l.pause, size: x.data.byteLength, usedAt: Date.now(), keep: 1 });
      else bad.add(x.key);
    }
    if (clips.length) {
      await store(clips);
      ordered = 0;
      misses = 0;
    }
    if (b.error) {
      void dropBatch(server, id).catch(() => {});
      throw new ServerError('failed', b.error);
    }
    at = b.next;
    // How fast it goes is only known after a while.
    if (b.paused) first = null;
    else first ??= { ready: b.ready, at: Date.now() };
    const made = first ? b.ready - first.ready : 0;
    const time = first ? (Date.now() - first.at) / 1000 : 0;
    progress(b.ready >= b.total ? undefined : made >= 8 && time > 8 ? ((b.total - b.ready) * time) / made : (offline.get().jobs[id]?.left ?? b.left), b.paused);
    if (at >= b.total) {
      await dropBatch(server, id).catch(() => {});
      return;
    }
  }
}

/** With other servers, or an older one, the phone has to ask for each sentence and stay awake. */
async function oneByOne(id: string, lang: string, missing: Line[], bad: Set<string>, store: Store_, progress: (left?: number) => void, signal: AbortSignal) {
  let next = 0;
  let done = 0;
  const since = Date.now();
  const worker = async () => {
    while (next < missing.length && !signal.aborted) {
      const { key, text, pause, voice } = missing[next++];
      for (let attempt = 0; ; attempt++) {
        try {
          const c = await clip({ doc: id, voice, text, pause, lang, to: docOf(id)?.saved?.to, priority: 50, keep: true, signal });
          await store([{ ...c, keep: 1 }]);
          break;
        } catch (e) {
          if (signal.aborted) return;
          if (attempt >= 3 && e instanceof ServerError && e.problem === 'failed' && bad.size < 5) {
            bad.add(key);
            break;
          }
          if (attempt >= 3 || (e as Error).name === 'QuotaExceededError') throw e;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      const time = (Date.now() - since) / 1000;
      progress(++done > 8 ? ((missing.length - done) * time) / done : undefined);
    }
  };
  // Two at a time: one being generated while the previous one travels.
  await Promise.all([worker(), worker()]);
}

/** The sentences of a document that are here, in order, to take them out in a file. It says what is missing if they are not. */
export async function recorded(id: string): Promise<{ d: DocMeta; clips: { key: string; chapter: number; title: string }[] } | undefined> {
  const own = docOf(id);
  if (!own) return;
  const face = await faceIn(own, own.saved ? own.saved.to : shownIn(own));
  const voice = own.saved?.voice ?? (face && voiceFor(face.d));
  const { d, c: content } = face ?? { d: own, c: undefined };
  if (!voice || !content) return void toast(t('noVoiceYet'), 'error');
  const list = lines(d, content, voice);
  let missing = 0;
  for (const l of list)
    if (!(await isSaved(id, l.voice, l.text, l.pause, shownIn(d))) && ++missing > tolerated(list.length)) {
      return void toast(t('exportNeeds'), 'info', { label: t('downloadAudio'), run: () => void downloadAll(id) });
    }
  return { d, clips: list.map((l) => ({ key: l.key, chapter: l.chapter, title: content.chapters[l.chapter].title || d.title })) };
}
