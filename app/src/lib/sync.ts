import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { hash } from './clips';
import { changeNotes, getContent, getSynced, putSynced, type Synced } from './db';
import { update } from './enrich';
import { t } from './i18n';
import { library, newId, toast } from './library';
import { notes, syncNotes } from './notes';
import { arrive, far, flush, player, seatAt, stopOf } from './player';
import { getSync, setSync, swapBooks, ServerError, type Carried, type SyncInfo } from './server';
import { activeServer, settings } from './settings';
import { skew } from './sign';
import { refreshServer, status } from './speech';
import { Store } from './store';
import { contentOf } from './tongue';
import type { DocContent, DocMeta, Mark, Note, Place, ServerConfig } from './types';

/**
 * Where the person is in each book, their bookmarks and their notes, carried between their own devices through their
 * server. The books are not: each device has its own copy, and it is the same one when its text is. It is turned on
 * in each device, because from then on the notes that only they read are also on the server.
 */
export const syncing = new Store<{ busy: boolean; /** The last time that everything was in its place. */ at: number; problem: boolean; /** Books with more notes or bookmarks than what fits there. */ over: string[] }>({ busy: false, at: 0, problem: false, over: [] });

/** The server in use, when what is read here is carried through it. */
export const syncServer = (): ServerConfig | null => {
  const s = activeServer(settings.get());
  const { id, state, info } = status.get();
  return s?.sync && id === s.id && state === 'online' && info?.sync?.state === 'on' ? s : null;
};

const flag = (id: string, sync: boolean) => settings.set((x) => ({ servers: x.servers.map((y) => (y.id === id ? { ...y, sync } : y)) }));

const blank = (id: string): Synced => ({ id, group: '', since: 0, at: 0, has: {} });
async function forgetAll(id: string) {
  turn++;
  seen = '';
  await putSynced(blank(id));
}

/** `join`: the devices of the person, when it is not of a family and another one has to accept this. */
export async function turnOn(s: ServerConfig, join?: string): Promise<SyncInfo> {
  const r = await setSync(s, { on: true, join });
  // Whatever was told the last time it was on, nobody may have it any more.
  await forgetAll(s.id);
  flag(s.id, true);
  await refreshServer();
  return r;
}
export async function turnOff(s: ServerConfig) {
  await setSync(s, { on: false });
  await forgetAll(s.id);
  flag(s.id, false);
  await refreshServer();
}
export const askSync = getSync;
export async function accept(s: ServerConfig, device: string, yes: boolean) {
  await setSync(s, { device, yes });
  await refreshServer();
}

// What there is of each book

/** The name of a text. The server gives the same one to the books of its library. */
export const printOf = (c: DocContent) => bytesToHex(sha256(utf8ToBytes(c.chapters.flatMap((x) => x.blocks.map((b) => b.text)).join('\n')))).slice(0, 32);

/** As the server does: the last one counts. Of two from before this was noted down, the one further on. */
const rank = (s: { at: number; old?: boolean; progress: number }) => (s.old ? [0, s.progress, s.at] : [1, s.at, 0]);
export function later(a: Parameters<typeof rank>[0], b: Parameters<typeof rank>[0]): boolean {
  const [x, y] = [rank(a), rank(b)];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

const ofDoc = (id: string, list = notes.get().list) => list.filter((n) => n.doc === id);
const edited = (n: Pick<Note, 'at' | 'edited'>) => n.edited ?? n.at;
const shown = (n: Pick<Note, 'at' | 'shown'>) => n.shown ?? n.at;

/** Changes with each thing that has to be carried. */
type Facts = Synced['has'][string];
export const factsOf = (d: DocMeta, mine: Note[]): Facts => [
  d.stop?.at ?? 0,
  hash((d.marks ?? []).map((m) => m.id).sort().join()),
  hash(mine.map((n) => `${n.id}:${edited(n)}:${shown(n)}`).sort().join()),
  hash(Object.entries(d.gone ?? {}).sort().join()),
];

/** The same with its times moved, in milliseconds: the clock of the server is the one that counts. */
const timed = (r: Carried, by: number): Carried => ({
  ...(r.stop && { stop: { ...r.stop, at: r.stop.at + by, done: r.stop.done && r.stop.done + by } }),
  ...(r.marks && { marks: r.marks.map((m) => ({ ...m, at: m.at + by })) }),
  ...(r.notes && { notes: r.notes.map((n) => ({ ...n, at: n.at + by, edited: edited(n) + by, shown: shown(n) + by })) }),
  ...(r.gone && { gone: Object.fromEntries(Object.entries(r.gone).map(([k, at]) => [k, at + by])) }),
});

/**
 * Places travel counted over the whole text, in paragraphs, as if it had a single chapter: two copies of a book may be
 * divided in different ways.
 */
const before = (parts: number[], chapter: number) => parts.slice(0, chapter).reduce((n, x) => n + x, 0);
export const flat = <P extends Place & { last?: number }>(p: P, parts: number[]): P => {
  const n = before(parts, p.chapter);
  return { ...p, chapter: 0, block: p.block + n, ...(p.last !== undefined && { last: p.last + n }) };
};
/** Undefined when this text has no such place. */
export function placeIn<P extends Place & { last?: number }>(p: P, parts: number[]): P | undefined {
  const all = p.block + before(parts, p.chapter);
  let chapter = 0;
  let n = 0;
  while (chapter < parts.length && all >= n + parts[chapter]) n += parts[chapter++];
  if (chapter >= parts.length) return;
  return { ...p, chapter, block: all - n, ...(p.last !== undefined && { last: Math.max(all - n, Math.min(parts[chapter] - 1, p.last + before(parts, p.chapter) - n)) }) };
}
/** What came of a book, with its places where they are in this copy. */
const settled = (r: Carried, parts: number[]): Carried => {
  const stop = r.stop && placeIn(r.stop, parts);
  return {
    gone: r.gone,
    ...(stop && { stop }),
    ...(r.marks && { marks: r.marks.flatMap((m) => placeIn(m, parts) ?? []) }),
    ...(r.notes && { notes: r.notes.map((n) => ({ ...n, place: n.place && placeIn(n.place, parts) })) }),
  };
};

/** What is sent of a book: what has changed since the last time. */
export function packed(d: DocMeta, mine: Note[], has?: Facts): Carried {
  const now = factsOf(d, mine);
  const parts = d.parts ?? [];
  return {
    ...(d.stop && now[0] !== has?.[0] && { stop: { ...flat(d.stop, parts), progress: d.progress, page: d.page, done: d.finishedAt } }),
    ...(d.marks?.length && now[1] !== has?.[1] && { marks: d.marks.map((m) => flat(m, parts)) }),
    ...(mine.length && now[2] !== has?.[2] && { notes: mine.map(({ doc: _, ...n }) => ({ ...n, ...(n.place && { place: flat(n.place, parts) }) })) }),
    ...(d.gone && now[3] !== has?.[3] && { gone: d.gone }),
  };
}

/** My notes of a book with those of another device. `seen`: until when that other one knew of mine. */
export function blend(doc: string, mine: Note[], r: Pick<Carried, 'notes' | 'gone'>, gone: Record<string, number>, seen: number): { put: Note[]; drop: Note[] } {
  const put: Note[] = [];
  for (const n of r.notes ?? []) {
    const old = mine.find((x) => x.id === n.id);
    if (!old) {
      if ((gone[n.id] ?? -1) < edited(n)) put.push({ ...n, doc });
      continue;
    }
    // The text and who can read it go each on their own: correcting a word does not open again what was closed.
    const words = edited(n) > edited(old);
    const who = shown(n) > shown(old) || (shown(n) === shown(old) && !n.open) ? n : old;
    if (!words && !!who.open === !!old.open && shown(who) === shown(old)) continue;
    put.push({ ...(words ? n : old), doc, open: who.open || undefined, shown: shown(who) });
    // Written on two devices that did not know of each other: nothing that someone has written is lost.
    if (words && edited(old) > seen && old.text !== n.text) put.push({ ...old, id: newId(), edited: undefined, open: undefined, shown: undefined });
  }
  // One that was taken away and came back has both things said of it.
  const back = new Set(put.map((n) => n.id));
  return { put, drop: mine.filter((n) => !back.has(n.id) && (r.gone?.[n.id] ?? -1) >= edited(n)) };
}

/** The one of my documents that goes with each text: the last one that was opened, if it is there twice. */
function chosen(): Map<string, DocMeta> {
  const out = new Map<string, DocMeta>();
  for (const d of library.get().docs) {
    const o = d.print && out.get(d.print);
    if (d.print && d.parts && !d.waiting && (!o || (d.openedAt ?? 0) > (o.openedAt ?? 0))) out.set(d.print, d);
  }
  return out;
}

/** Documents from before this was noted down learn what text they are and when they were last read. */
async function prepare() {
  for (const { id } of library.get().docs.filter((d) => !d.waiting && (!d.print || !d.parts || (!d.stop && d.progress > 0.003)))) {
    const d = library.get().docs.find((x) => x.id === id);
    const [own, c] = d ? [await getContent(id), await contentOf(d)] : [];
    if (!d || !own || !c) continue;
    const print = printOf(own);
    const stop = stopOf(d, c);
    const parts = own.chapters.map((x) => x.blocks.length);
    await update(id, (x) => ({ print, parts, ...(!x.stop && x.progress > 0.003 && stop && { stop: { ...stop, at: x.openedAt ?? x.addedAt, old: true } }) }));
    // A library of hundreds of books must not stop the page.
    await new Promise((r) => setTimeout(r));
  }
}

const find = (id: string) => library.get().docs.find((d) => d.id === id);

/**
 * What came of a book from the other devices. `has`: what the server knows of it. Returns what it knows now, unless there
 * is something here that it has yet to be told.
 */
async function apply(id: string, came: Carried, seen: number, has: Facts | undefined, live: () => boolean): Promise<Facts | undefined> {
  const first = find(id);
  if (!first) return;
  const r = settled(came, first.parts ?? []);
  const read = r.stop ? await contentOf(first) : undefined;
  if (!live()) return;
  if (player.get().doc?.id === id) flush();
  // From here on everything is changed in one go: whatever the person does comes before or after, and never in between.
  const d = find(id);
  if (!d) return;
  const clean = String(factsOf(d, ofDoc(id))) === String(has);
  const now = player.get();
  const open = now.doc?.id === id;
  const c = (open ? now.content : null) ?? read;
  const change: Partial<DocMeta> = {};
  let go: (() => void) | undefined;
  if (r.stop && c && (!d.stop || later(r.stop, { ...d.stop, progress: d.progress }))) {
    const { by = '', progress, page: _, done, ...stop } = r.stop;
    const seat = seatAt(d, c, stop);
    if (seat && open) go = () => arrive(id, stop, by);
    // What is being heard here is the last thing read, and it is not taken away from whoever is listening.
    if (seat && !(open && now.playing)) {
      // If it goes on moving before it is opened here, the way back is still to where this one was.
      const back = d.came?.back ?? d.stop;
      Object.assign(change, seat, {
        stop, within: undefined, last: done ? undefined : { ...stop }, finishedAt: done || undefined, progress: done ? 1 : (seat.progress ?? progress),
        openedAt: Math.max(d.openedAt ?? 0, stop.at), came: !open && back && d.progress > 0.003 && far(d, c, back, stop) ? { by, back } : undefined,
      });
    }
  }
  const marks = d.marks ?? [];
  const gone = (m: Mark) => Math.max(r.gone?.[m.id] ?? -1, d.gone?.[m.id] ?? -1) >= m.at;
  const more = (r.marks ?? []).filter((m) => !marks.some((x) => x.id === m.id) && !gone(m));
  if (more.length || marks.some(gone)) change.marks = [...marks.filter((m) => !gone(m)), ...more];
  // A note that is already in another document of mine with the same text stays there.
  const taken = new Set(notes.get().list.filter((n) => n.doc !== id).map((n) => n.id));
  const { put, drop } = blend(id, ofDoc(id), { ...r, notes: r.notes?.filter((n) => !taken.has(n.id)) }, d.gone ?? {}, seen);
  const saving: Promise<unknown>[] = [];
  if (Object.keys(change).length) saving.push(update(id, () => change));
  if (put.length || drop.length) {
    const out = new Set([...put, ...drop].map((n) => n.id));
    notes.set((s) => ({ list: [...s.list.filter((n) => !out.has(n.id)), ...put] }));
    saving.push(changeNotes(put, drop.map((n) => n.id)));
  }
  const after = factsOf(find(id)!, ofDoc(id));
  go?.();
  await Promise.all(saving);
  // The others stop reading from here what was closed there.
  if (d.told && (put.length || drop.length)) void syncNotes(id, true);
  return clean && put.every((n) => r.notes?.some((x) => x.id === n.id)) ? after : undefined;
}

// When

/** At once: books, and how much they take. The server takes ten megabytes, and each letter may be three. */
const MANY = 40;
const WEIGHT = 3e6;
let again = false;
/** What the server had from the others the last time. */
let seen = '';
/** Times in a row that it could not be done. */
let failed = 0;
/** Changes when it is turned on or off: what was on its way no longer counts. */
let turn = 0;

export async function run(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  const s = syncServer();
  if (!s || !library.get().loaded) return;
  if (syncing.get().busy) return void (again = true);
  syncing.set({ busy: true });
  const rev = `${s.id} ${status.get().info!.sync!.rev}`;
  const mine = turn;
  // Every wait may end with it turned off, or with another server.
  const live = () => turn === mine && syncServer()?.id === s.id;
  try {
    await prepare();
    let st: Synced = (await getSynced(s.id)) ?? blank(s.id);
    const here = new Set([...chosen().values()].map((d) => d.id));
    st.has = Object.fromEntries(Object.entries(st.has).filter(([id]) => here.has(id)));
    const facts = (id: string) => factsOf(find(id)!, ofDoc(id));
    let todo = [...here].filter((id) => find(id) && String(facts(id)) !== String(st.has[id]));
    const over = new Set<string>();
    for (let more = rev !== seen; more || todo.length; ) {
      if (!live()) return;
      const by = Math.round(skew(s.token!));
      const sent = new Map<string, Facts>();
      const books: Record<string, Carried> = {};
      const want: string[] = [];
      let weight = 0;
      let used = 0;
      for (const id of todo) {
        const d = find(id);
        if (d?.print) {
          const x = timed(packed(d, ofDoc(id), st.has[id]), by);
          const size = JSON.stringify(x).length;
          if (sent.size && (sent.size >= MANY || weight + size > WEIGHT)) break;
          weight += size;
          sent.set(id, facts(id));
          if (Object.keys(x).length) books[d.print] = x;
          if (!st.has[id]) want.push(d.print);
        }
        used++;
      }
      const started = Date.now();
      let r: Awaited<ReturnType<typeof swapBooks>>;
      try {
        r = await swapBooks(s, { group: st.group, since: st.since, want, books });
      } catch (e) {
        if (!(e instanceof ServerError) || e.status !== 413 || sent.size !== 1) throw e;
        // This one alone does not fit. The rest goes on.
        const d = find([...sent.keys()][0]);
        todo = todo.slice(used);
        if (!d?.print) continue;
        over.add(d.id);
        // Even so, what was closed or deleted has to be.
        const shut = Object.fromEntries(ofDoc(d.id).filter((n) => !n.open && n.shown).map((n) => [n.id, n.shown! + by]));
        await swapBooks(s, { group: st.group, since: st.since, want: [], books: { [d.print]: { shut, gone: timed({ gone: d.gone }, by).gone } } });
        continue;
      }
      if (!live()) return;
      // What did not fit there is not there, and what it has of a book may come in the next turn.
      const now = chosen();
      const [no, left] = [r.over, r.left].map((l) => new Set((l ?? []).flatMap((print) => now.get(print)?.id ?? [])));
      for (const id of no) over.add(id);
      for (const [id, f] of sent) if (!no.has(id) && !left.has(id)) st.has[id] = f;
      for (const [print, x] of Object.entries(r.books)) {
        const d = now.get(print);
        const f = d && (await apply(d.id, timed(x, -by), st.at, st.has[d.id], live));
        if (!live()) return;
        if (f) st.has[d.id] = f;
      }
      st = { ...st, group: r.group, since: r.rev, at: r.more ? st.at : started };
      await putSynced(st);
      todo = [...todo.slice(used), ...[...left].filter((id) => sent.has(id))];
      more = r.more;
    }
    seen = rev;
    failed = 0;
    syncing.set({ at: Date.now(), problem: false, over: [...over].flatMap((id) => find(id)?.title ?? []) });
  } catch (e) {
    if (!(e instanceof ServerError)) console.error(e);
    syncing.set({ problem: true });
    if (e instanceof ServerError && e.status === 409) {
      // What was told to one group is not for another. If this device is in a new one, it starts from nothing.
      if (live()) await forgetAll(s.id);
      void refreshServer();
    }
    // Nothing else may change here or there to remind it.
    soon(Math.min(600000, 5000 * 2 ** failed++));
  } finally {
    syncing.set({ busy: false });
    if (again) {
      again = false;
      soon(500);
    }
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let due = 0;
function soon(ms: number) {
  const at = Date.now() + ms;
  if (timer && due <= at) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(() => void run(), ms);
}

/** While something is heard, where it is goes from time to time. Everything else, in a moment. */
const LISTENING = 30000;
export function startSync() {
  let now = '';
  const look = () => {
    const s = activeServer(settings.get());
    const { id, state, info } = status.get();
    const mine = s && id === s.id && state === 'online' ? info?.sync : undefined;
    const next = mine ? `${s!.id} ${mine.state} ${mine.rev}` : '';
    if (next === now) return;
    now = next;
    if (s?.sync && mine?.state === 'off') {
      // Another device said that this one is not theirs, or the server is now for other people.
      flag(s.id, false);
      toast(t('syncEnded', { s: s.name }));
    } else if (mine?.state === 'on') void run();
  };
  look();
  status.subscribe(look);
  let { docs } = library.get();
  library.subscribe(() => {
    if (docs === library.get().docs) return;
    const before = new Map(docs.map((d) => [d.id, d]));
    docs = library.get().docs;
    if (!syncServer()) return;
    const more = docs.some((d) => {
      const o = before.get(d.id);
      return d !== o && (!o || d.marks !== o.marks || d.gone !== o.gone || d.finishedAt !== o.finishedAt || d.waiting !== o.waiting);
    });
    soon(more || !player.get().playing ? 2000 : LISTENING);
  });
  notes.subscribe(() => void (syncServer() && soon(2000)));
  let { playing } = player.get();
  player.subscribe(() => {
    if (playing === player.get().playing) return;
    playing = player.get().playing;
    if (!playing && syncServer()) soon(800);
  });
  document.addEventListener('visibilitychange', () => void (document.visibilityState === 'hidden' && timer && void run()));
}

