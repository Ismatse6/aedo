import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { hash } from './clips';
import { changeLate, changeNotes, changeSynced, getContent, getLate, getSynced, putSynced, type Synced } from './db';
import { update } from './enrich';
import { t } from './i18n';
import { library, toast } from './library';
import { notes, syncNotes } from './notes';
import { arrive, far, flush, player, seatAt, stopOf } from './player';
import { getSync, setSync, swapBooks, ServerError, type Carried, type SyncInfo } from './server';
import { activeServer, settings } from './settings';
import { moment } from './sign';
import { refreshServer, status } from './speech';
import { Store } from './store';
import { contentOf, faceOf, outside } from './tongue';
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
  // What is still to be told stays: nobody else has it.
  await changeSynced(id, (s) => ({ ...blank(id), who: s.who, once: s.once }));
}
/** Who it was carried for the last time from this device, if it was someone else: what it has is theirs. */
export async function whose(s: ServerConfig): Promise<string | undefined> {
  const who = (await getSynced(s.id))?.who;
  return who && who.id !== s.me?.id ? who.name : undefined;
}
/**
 * The server has forgotten this device, and it is a new one for it. What was closed on the others meanwhile is not known:
 * until it is, nobody reads from here what was open.
 */
export async function relinked(id: string) {
  if (!(await getSynced(id))?.once) return;
  // Nor in what is still to be told of the books that are no longer here.
  const shut = (n: Omit<Note, 'doc'>) => (n.open ? { ...n, open: undefined, shown: 0 } : n);
  await changeLate(id, (l) => Object.fromEntries(Object.entries(l).map(([k, x]) => [k, { ...x, what: { ...x.what, notes: x.what.notes?.map(shut) } }])));
  const list = notes.get().list.filter((n) => n.open).map((n) => ({ ...n, open: undefined, shown: 0 }));
  if (list.length) {
    notes.set((s) => ({ list: s.list.map((n) => list.find((x) => x.id === n.id) ?? n) }));
    await changeNotes(list, []);
  }
  await forgetAll(id);
}

/** It is being turned on or off here. The server may say so in another way before it answers, and that is not yet news. */
let turning = false;
async function turned<T>(f: () => Promise<T>): Promise<T> {
  turning = true;
  try {
    return await f();
  } finally {
    turning = false;
    await refreshServer();
  }
}
/** `join`: the devices of the person, when it is not of a family and another one has to accept this. */
export const turnOn = (s: ServerConfig, join?: string): Promise<SyncInfo> => turned(async () => {
  const r = await setSync(s, { on: true, join });
  // Whatever was told the last time it was on, nobody may have it any more.
  await forgetAll(s.id);
  await putSynced({ ...blank(s.id), once: true, ...(s.me && { who: { id: s.me.id, name: s.me.name } }) });
  flag(s.id, true);
  return r;
});
export const turnOff = (s: ServerConfig) => turned(async () => {
  await setSync(s, { on: false });
  await forgetAll(s.id);
  flag(s.id, false);
});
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

const edited = (n: Pick<Note, 'at' | 'edited'>) => n.edited ?? n.at;
const shown = (n: Pick<Note, 'at' | 'shown'>) => n.shown ?? n.at;

type Times = Record<string, number>;
const latest = (...all: (Times | undefined)[]) => {
  const out: Times = {};
  for (const [k, at] of all.flatMap((x) => Object.entries(x ?? {}))) out[k] = Math.max(at, out[k] ?? 0);
  return out;
};
const goneOf = (docs: DocMeta[]) => latest(...docs.map((d) => d.gone));
/** What was deleted of a book, also if it was noted down in another copy of it. */
export const goneHere = (id: string): Times => goneOf([...copies().values()].find((l) => l.some((d) => d.id === id)) ?? [find(id)].filter((d) => !!d));
/** Where the person is, in any of them. */
const ahead = (docs: DocMeta[]) => docs.reduce<DocMeta | undefined>((a, d) => (d.stop && (!a || later({ ...d.stop, progress: d.progress }, { ...a.stop!, progress: a.progress })) ? d : a), undefined);
const notesIn = (docs: DocMeta[], list = notes.get().list) => list.filter((n) => docs.some((d) => d.id === n.doc));

/** Changes with each thing that has to be carried. */
type Facts = Synced['has'][string];
export const factsOf = (docs: DocMeta[], mine: Note[]): Facts => [
  ahead(docs)?.stop?.at ?? 0,
  hash(docs.flatMap((d) => d.marks ?? []).map((m) => m.id).sort().join()),
  hash(mine.map((n) => `${n.id}:${edited(n)}:${shown(n)}`).sort().join()),
  hash(Object.entries(goneOf(docs)).sort().join()),
];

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
/** What is sent of a book: what has changed since the last time. `docs`: the copies of it that are here. */
export function packed(docs: DocMeta[], mine: Note[], has?: Facts): Carried {
  const now = factsOf(docs, mine);
  const d = ahead(docs);
  const parts = new Map(docs.map((x) => [x.id, x.parts ?? []]));
  const marks = docs.flatMap((x) => (x.marks ?? []).map((m) => flat(m, parts.get(x.id)!)));
  const gone = goneOf(docs);
  return {
    ...(d?.stop && now[0] !== has?.[0] && { stop: { ...flat(outside(d.stop), parts.get(d.id)!), progress: d.progress, page: d.page, done: d.finishedAt } }),
    ...(marks.length && now[1] !== has?.[1] && { marks }),
    ...(mine.length && now[2] !== has?.[2] && { notes: mine.map(({ doc, ...n }) => ({ ...n, ...(n.place && { place: flat(n.place, parts.get(doc) ?? []) }) })) }),
    ...(Object.keys(gone).length && now[3] !== has?.[3] && { gone, wiped: Object.assign({}, ...docs.map((x) => x.wiped)) as Carried['wiped'] }),
  };
}
/** Of what does not fit, what takes something away: closing or deleting a note cannot wait until there is room. */
const ends = (x: Carried): Carried => ({
  gone: x.gone, wiped: x.wiped,
  shut: latest(x.shut, Object.fromEntries((x.notes ?? []).filter((n) => !n.open && n.shown).map((n) => [n.id, n.shown!]))),
});

/** The text that is left behind when another device wrote over it without knowing of it. The server gives it the same name. */
export const spare = (n: Note): Note => ({ ...n, id: bytesToHex(sha256(utf8ToBytes(`${n.id}:${edited(n)}`))).slice(0, 32), base: undefined, trail: undefined, open: undefined, shown: undefined });

/**
 * My notes of a book with those of another device. A new one goes to `doc`, and the rest stay in the copy where they are.
 * `told`: the server already knew all of mine, and it is the one that sets aside what two devices wrote at the same time.
 */
export function blend(doc: string, mine: Note[], r: Pick<Carried, 'notes' | 'gone'>, gone: Times, told: boolean): { put: Note[]; drop: Note[] } {
  const put: Note[] = [];
  for (const { base, trail: _, ...n } of r.notes ?? []) {
    const old = mine.find((x) => x.id === n.id);
    const end = gone[n.id] ?? -1;
    if (!old) {
      // Deleted here, and written again there without knowing it: nobody else reads it until that is chosen once more.
      if (end < edited(n)) put.push({ ...n, doc, ...(shown(n) <= end && { open: undefined, shown: end }) });
      continue;
    }
    // The text and who can read it go each on their own: correcting a word does not open again what was closed.
    const words = edited(n) > edited(old);
    const who = shown(n) > shown(old) || (shown(n) === shown(old) && !n.open) ? n : old;
    const text = words ? n : old;
    // What is opened is the text that one had in front: a later one, written for oneself, is not shown until it is chosen again.
    const open = (who.open && (text === who || text.open || edited(n) === edited(old))) || undefined;
    if (!words && !!open === !!old.open && shown(who) === shown(old)) continue;
    put.push({ ...text, doc: old.doc, open, shown: shown(who) });
    if (words && !told && old.base !== undefined && edited(old) > (base ?? 0) && old.text !== n.text) put.push(spare(old));
  }
  // One that was taken away and came back has both things said of it.
  const back = new Set(put.map((n) => n.id));
  const drop = mine.filter((n) => !back.has(n.id) && (r.gone?.[n.id] ?? -1) >= edited(n));
  // Deleted there without having seen what had just been written here.
  if (!told) put.push(...drop.filter((n) => n.base !== undefined).map(spare));
  return { put, drop };
}

/** The copies of each text, which may be here twice. What comes goes to the first one: the last that was opened. */
function copies(): Map<string, DocMeta[]> {
  const out = new Map<string, DocMeta[]>();
  for (const d of library.get().docs) if (d.print && d.parts && !d.waiting) out.set(d.print, [...(out.get(d.print) ?? []), d]);
  for (const l of out.values()) l.sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
  return out;
}

/** A book goes away, perhaps with things of it that the other devices do not know yet. If they cannot be kept, it fails. */
export async function keepLate(d: DocMeta, content: DocContent) {
  const to = settings.get().servers.filter((s) => s.sync);
  if (!to.length) return;
  const [print, parts] = [d.print ?? printOf(content), d.parts ?? content.chapters.map((x) => x.blocks.length)];
  const now = { ...(find(d.id) ?? d), print, parts };
  const what = packed([now], notesIn([now]));
  for (const { id, me } of to) {
    const key = me ? `${me.id}:${print}` : print;
    if (Object.keys(what).length) await changeLate(id, (l) => ({ ...l, [key]: { title: d.title, of: me?.id, what: merged(l[key]?.what, what) } }));
    // If it comes back, everything about it is asked for again.
    await changeSynced(id, (s) => ({ ...s, has: Object.fromEntries(Object.entries(s.has).filter(([k]) => k !== print)) }));
  }
}
function merged(a: Carried = {}, b: Carried): Carried {
  const all = <T extends { id: string }>(x: T[] = [], y: T[] = []) => [...new Map([...x, ...y].map((m) => [m.id, m])).values()];
  return { stop: a.stop && (!b.stop || later(a.stop, b.stop)) ? a.stop : b.stop, marks: all(a.marks, b.marks), notes: all(a.notes, b.notes), gone: latest(a.gone, b.gone), wiped: { ...a.wiped, ...b.wiped } };
}

/** What was noted down with the clock ahead, before knowing it, would win over whatever came after. */
async function notAhead() {
  const top = moment();
  const min = <T extends number | undefined>(x: T) => (x === undefined ? x : Math.min(x, top)) as T;
  const list = notes.get().list.filter((n) => Math.max(n.at, edited(n), shown(n)) > top);
  const fixed = new Map(list.map((n) => [n.id, { ...n, at: min(n.at), edited: min(n.edited), shown: min(n.shown), base: min(n.base), trail: n.trail?.map(min) }]));
  if (list.length) {
    notes.set((s) => ({ list: s.list.map((n) => fixed.get(n.id) ?? n) }));
    await changeNotes([...fixed.values()], []);
  }
  for (const { id, stop, marks, gone, finishedAt } of library.get().docs) {
    if (Math.max(stop?.at ?? 0, finishedAt ?? 0, ...(marks ?? []).map((m) => m.at), ...Object.values(gone ?? {})) <= top) continue;
    await update(id, (d) => ({
      stop: d.stop && { ...d.stop, at: min(d.stop.at) }, finishedAt: min(d.finishedAt), marks: d.marks?.map((m) => ({ ...m, at: min(m.at) })),
      gone: d.gone && Object.fromEntries(Object.entries(d.gone).map(([k, at]) => [k, min(at)])),
    }));
  }
  // What the others read from here is compared with the rest as well.
  for (const doc of new Set(list.filter((n) => n.open).map((n) => n.doc))) void syncNotes(doc, true);
}

/** Documents from before this was noted down learn what text they are and when they were last read. */
export async function prepare(signal?: AbortSignal) {
  for (const { id } of library.get().docs.filter((d) => !d.waiting && (!d.print || !d.parts || (!d.stop && d.progress > 0.003)))) {
    if (signal?.aborted) return;
    const d = library.get().docs.find((x) => x.id === id);
    // One that cannot be read does not keep the others waiting.
    const [own, c] = d ? await Promise.all([getContent(id), contentOf(d)]).catch(() => []) : [];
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
 * What came of a book from the other devices. `has`: what the server knows of it. Returns what it knows now, null when
 * there is something here that it has yet to be told, or nothing if it has to be asked for again.
 */
async function apply(print: string, came: Carried, has: Facts | undefined, live: () => boolean): Promise<Facts | null | undefined> {
  const first = copies().get(print)?.[0];
  if (!first) return;
  const stop = came.stop && placeIn(came.stop, first.parts!);
  const read = stop ? await contentOf(first) : undefined;
  if (!live()) return;
  if (copies().get(print)?.some((d) => d.id === player.get().doc?.id)) flush();
  // From here on everything is changed in one go: whatever the person does comes before or after, and never in between.
  const docs = copies().get(print) ?? [];
  const d = docs.find((x) => x.id === first.id);
  if (!d) return;
  const { id } = d;
  const mine = notesIn(docs);
  const clean = String(factsOf(docs, mine)) === String(has);
  const now = player.get();
  const open = now.doc?.id === id;
  const c = (open ? now.content : null) ?? read;
  const changes = new Map<string, Partial<DocMeta>>();
  const change = (x: DocMeta, o: Partial<DocMeta>) => void changes.set(x.id, { ...changes.get(x.id), ...o });
  let go: (() => void) | undefined;
  if (stop && c && (!d.stop || later(stop, { ...d.stop, progress: d.progress }))) {
    const { by = '', progress, page: _, done, ...to } = stop;
    const seat = seatAt(d, c, to);
    // Unless it was paused, or they went somewhere else, while this was being kept.
    const same = () => { const p = player.get(); return p.index === now.index && p.chapter === now.chapter && p.jumps === now.jumps; };
    if (seat && open) go = () => void ((now.playing ? player.get().playing : same()) && arrive(id, to, by));
    // What is being heard here is the last thing read, and it is not taken away from whoever is listening.
    if (seat && !(open && now.playing)) {
      // If it goes on moving before it is opened here, the way back is still to where this one was.
      const back = d.came?.back ?? d.stop;
      change(d, {
        ...seat, stop: to, within: undefined, last: done ? undefined : { ...to }, finishedAt: done || undefined, progress: done ? 1 : (seat.progress ?? progress),
        openedAt: Math.max(d.openedAt ?? 0, to.at), came: !open && back && d.progress > 0.003 && far(d, c, back, to) ? { by, back } : undefined,
      });
    }
  }
  const taken = latest(came.gone, goneOf(docs));
  const gone = (m: Mark) => (taken[m.id] ?? -1) >= m.at;
  const marked = new Set(docs.flatMap((x) => (x.marks ?? []).map((m) => m.id)));
  const more = (came.marks ?? []).flatMap((m) => (marked.has(m.id) || gone(m) ? [] : (placeIn(m, d.parts!) ?? [])));
  for (const x of docs) if (x.marks?.some(gone) || (x === d && more.length)) change(x, { marks: [...(x.marks ?? []).filter((m) => !gone(m)), ...(x === d ? more : [])] });
  // What was taken away there, for whoever brings it back from a copy to know that it had been.
  const still = new Set([...[...mine, ...(came.notes ?? [])].filter((n) => edited(n) > (taken[n.id] ?? -1)), ...[...docs.flatMap((x) => x.marks ?? []), ...(came.marks ?? [])].filter((m) => !gone(m))].map((x) => x.id));
  const lost = Object.entries(came.gone ?? {}).filter(([k, at]) => !still.has(k) && at > (d.gone?.[k] ?? -1));
  if (lost.length) change(d, { gone: { ...d.gone, ...Object.fromEntries(lost) } });
  // Each note where it is in the copy that has it.
  const partsOf = (n: string) => docs.find((x) => x.id === mine.find((m) => m.id === n)?.doc)?.parts ?? d.parts!;
  const theirs = came.notes?.map((n) => ({ ...n, place: n.place && placeIn(n.place, partsOf(n.id)) }));
  const { put, drop } = blend(id, mine, { notes: theirs, gone: came.gone }, goneOf(docs), clean);
  const was = { docs, list: notes.get().list };
  const saving: Promise<unknown>[] = [...changes].map(([x, o]) => update(x, () => o));
  if (put.length || drop.length) {
    const out = new Set([...put, ...drop].map((n) => n.id));
    notes.set((s) => ({ list: [...s.list.filter((n) => !out.has(n.id)), ...put] }));
    saving.push(changeNotes(put, drop.map((n) => n.id)));
  }
  const left = new Map([...changes.keys()].map((x) => [x, find(x)]));
  const after = copies().get(print)!;
  const facts = factsOf([after.find((x) => x.id === id)!, ...after.filter((x) => x.id !== id)], notesIn(after));
  try {
    await Promise.all(saving);
  } catch (e) {
    // What could not be written is not here either: with it in sight, the next time it would be taken as kept.
    const old = (x: DocMeta) => (left.get(x.id) === x ? was.docs.find((y) => y.id === x.id)! : x);
    library.set((l) => ({ docs: l.docs.map(old) }));
    player.set((p) => (p.doc && left.has(p.doc.id) ? { doc: faceOf(find(p.doc.id)!, p.content) } : {}));
    const ours = new Set([...put, ...drop].map((n) => n.id));
    notes.set((s) => ({ list: [...s.list.filter((n) => !put.includes(n)), ...was.list.filter((n) => ours.has(n.id) && !s.list.some((x) => x.id === n.id && !put.includes(x)))] }));
    throw e;
  }
  if (live()) go?.();
  // The others stop reading from here what was closed there.
  for (const x of docs) if (x.told && [...put, ...drop].some((n) => n.doc === x.id)) void syncNotes(x.id, true);
  return clean && put.every((n) => came.notes?.some((x) => x.id === n.id)) ? facts : null;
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

const noRoom = (e: unknown) => {
  if (!(e instanceof ServerError) || e.status !== 507) throw e;
};
/** What is no longer here, one by one: it may be a lot, and nothing is expected back. Returns what does not fit there, which stays here, and whether it is for lack of room. */
async function sendLate(s: ServerConfig, group: string, live: () => boolean): Promise<{ over: string[]; full?: ServerError }> {
  const over: string[] = [];
  let full: ServerError | undefined;
  for (const [key, x] of Object.entries(await getLate(s.id))) {
    if (!live()) break;
    // That of whoever used this device before waits for them.
    if (x.of !== s.me?.id) continue;
    const print = key.split(':').pop()!;
    const send = (o: Carried) => swapBooks(s, { group, since: 1e14, want: [], books: { [print]: o } });
    const fits = await send(x.what).then(
      (r) => !r.over?.includes(print),
      async (e) => {
        if (!(e instanceof ServerError) || (e.status !== 413 && e.status !== 507)) throw e;
        // Without room, the server has already closed and deleted what had to be.
        if (e.status === 413) await send(ends(x.what)).catch(noRoom);
        else full = e;
        return e.status === 413 ? false : undefined;
      },
    );
    // Without room, it is tried again later.
    if (fits === undefined) continue;
    if (!fits) over.push(x.title);
    // It may have been added and deleted again meanwhile.
    else await changeLate(s.id, (l) => Object.fromEntries(Object.entries(l).filter(([k, y]) => k !== key || JSON.stringify(y) !== JSON.stringify(x))));
  }
  return { over, full };
}

/** The server knows these versions: what is written from now on is over them. */
async function known(list: Omit<Note, 'doc'>[]) {
  const now = new Map(list.filter((n) => n.base !== undefined).map((n) => [n.id, edited(n)]));
  const done = notes.get().list.filter((n) => n.base !== undefined && now.get(n.id) === edited(n)).map((n) => ({ ...n, base: undefined, trail: undefined }));
  if (!done.length) return;
  notes.set((s) => ({ list: s.list.map((n) => done.find((x) => x.id === n.id) ?? n) }));
  await changeNotes(done, []);
}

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
    await notAhead();
    let st: Synced = (await getSynced(s.id)) ?? blank(s.id);
    const late = await sendLate(s, st.group, live);
    const over = new Set(late.over);
    const here = copies();
    const all = Object.keys(st.has).length;
    st.has = Object.fromEntries(Object.entries(st.has).filter(([print]) => here.has(print)));
    if (Object.keys(st.has).length < all) await putSynced(st);
    const facts = (docs: DocMeta[]) => factsOf(docs, notesIn(docs));
    let todo = [...here].filter(([print, docs]) => String(facts(docs)) !== String(st.has[print])).map(([print]) => print);
    let { full } = late;
    const tooMuch = (print: string) => void over.add(copies().get(print)?.[0].title ?? '');
    for (let more = rev !== seen; more || todo.length; ) {
      if (!live()) return;
      const all = copies();
      const sent = new Map<string, Facts>();
      const books: Record<string, Carried> = {};
      const want: string[] = [];
      let weight = 0;
      let used = 0;
      for (const print of todo) {
        const docs = all.get(print);
        if (docs) {
          const x = packed(docs, notesIn(docs), st.has[print]);
          const size = JSON.stringify(x).length;
          if (sent.size && (sent.size >= MANY || weight + size > WEIGHT)) break;
          weight += size;
          sent.set(print, facts(docs));
          if (Object.keys(x).length) books[print] = x;
          if (!st.has[print]) want.push(print);
        }
        used++;
      }
      const started = Date.now();
      let r: Awaited<ReturnType<typeof swapBooks>>;
      try {
        r = await swapBooks(s, { group: st.group, since: st.since, want, books });
      } catch (e) {
        if (e instanceof ServerError && e.status === 507 && sent.size) {
          // There is no room for these, but the rest may also have something to close or to delete.
          full = e;
          todo = todo.slice(used);
          continue;
        }
        if (!(e instanceof ServerError) || e.status !== 413 || sent.size !== 1) throw e;
        // This one alone does not fit. The rest goes on.
        const [print] = sent.keys();
        todo = todo.slice(used);
        tooMuch(print);
        const docs = all.get(print)!;
        await swapBooks(s, { group: st.group, since: st.since, want: [], books: { [print]: ends(packed(docs, notesIn(docs))) } }).catch(noRoom);
        continue;
      }
      if (!live()) return;
      // What did not fit there is not there, and what it has of a book may come in the next turn.
      const left = new Set(r.left);
      for (const print of r.over ?? []) tooMuch(print);
      for (const [print, f] of sent) if (!r.over?.includes(print) && !left.has(print)) st.has[print] = f;
      await known(Object.entries(books).flatMap(([print, x]) => (r.over?.includes(print) ? [] : (x.notes ?? []))));
      for (const [print, x] of Object.entries(r.books)) {
        const f = await apply(print, x, st.has[print], live);
        if (!live()) return;
        if (f) st.has[print] = f;
        // It went away, or another copy took its place, in the meantime.
        else if (f === undefined) delete st.has[print];
      }
      st = { ...st, group: r.group, since: r.rev, at: r.more ? st.at : started };
      await putSynced(st);
      todo = [...todo.slice(used), ...[...left].filter((print) => sent.has(print))];
      more = r.more;
    }
    if (full) throw full;
    seen = rev;
    failed = 0;
    syncing.set({ at: Date.now(), problem: false, over: [...over].filter(Boolean) });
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
    if (turning) return;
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

