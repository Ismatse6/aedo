import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { hash } from './clips';
import { deleteNotes, getContent, getSynced, putNotes, putSynced, type Synced } from './db';
import { update } from './enrich';
import { t } from './i18n';
import { library, newId, toast } from './library';
import { notes, syncNotes } from './notes';
import { arrive, far, player, seatAt, stopOf } from './player';
import { getSync, setSync, swapBooks, ServerError, type Carried, type SyncInfo } from './server';
import { activeServer, settings } from './settings';
import { skew } from './sign';
import { refreshServer, status } from './speech';
import { Store } from './store';
import { contentOf } from './tongue';
import type { DocContent, DocMeta, Mark, Note, ServerConfig } from './types';

/**
 * Where the person is in each book, their bookmarks and their notes, carried between their own devices through their
 * server. The books are not: each device has its own copy, and it is the same one when its text is. It is turned on
 * in each device, because from then on the notes that only they read are also on the server.
 */
export const syncing = new Store<{ busy: boolean; /** The last time that everything was in its place. */ at: number; problem: boolean }>({ busy: false, at: 0, problem: false });

/** The server in use, when what is read here is carried through it. */
export const syncServer = (): ServerConfig | null => {
  const s = activeServer(settings.get());
  const { id, state, info } = status.get();
  return s?.sync && id === s.id && state === 'online' && info?.sync?.state === 'on' ? s : null;
};

const flag = (id: string, sync: boolean) => settings.set((x) => ({ servers: x.servers.map((y) => (y.id === id ? { ...y, sync } : y)) }));

/** `join`: the devices of the person, when it is not of a family and another one has to accept this. */
export async function turnOn(s: ServerConfig, join?: string): Promise<SyncInfo> {
  const r = await setSync(s, { on: true, join });
  flag(s.id, true);
  await refreshServer();
  return r;
}
export async function turnOff(s: ServerConfig) {
  await setSync(s, { on: false });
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

/** Changes with each thing that has to be carried. */
type Facts = Synced['has'][string];
export const factsOf = (d: DocMeta, mine: Note[]): Facts => [
  d.stop?.at ?? 0,
  hash((d.marks ?? []).map((m) => m.id).sort().join()),
  hash(mine.map((n) => `${n.id}:${edited(n)}`).sort().join()),
  hash(Object.entries(d.gone ?? {}).sort().join()),
];

/** The same with its times moved, in milliseconds: the clock of the server is the one that counts. */
const timed = (r: Carried, by: number): Carried => ({
  ...(r.stop && { stop: { ...r.stop, at: r.stop.at + by, done: r.stop.done && r.stop.done + by } }),
  ...(r.marks && { marks: r.marks.map((m) => ({ ...m, at: m.at + by })) }),
  ...(r.notes && { notes: r.notes.map((n) => ({ ...n, at: n.at + by, edited: edited(n) + by })) }),
  ...(r.gone && { gone: Object.fromEntries(Object.entries(r.gone).map(([k, at]) => [k, at + by])) }),
});

/** What is sent of a book: what has changed since the last time. */
export function packed(d: DocMeta, mine: Note[], has?: Facts): Carried {
  const now = factsOf(d, mine);
  return {
    ...(d.stop && now[0] !== has?.[0] && { stop: { ...d.stop, progress: d.progress, page: d.page, done: d.finishedAt } }),
    ...(d.marks?.length && now[1] !== has?.[1] && { marks: d.marks }),
    ...(mine.length && now[2] !== has?.[2] && { notes: mine.map(({ doc: _, ...n }) => n) }),
    ...(d.gone && now[3] !== has?.[3] && { gone: d.gone }),
  };
}

/** My notes of a book with those of another device. `seen`: until when that other one knew of mine. */
export function blend(doc: string, mine: Note[], r: Pick<Carried, 'notes' | 'gone'>, gone: Record<string, number>, seen: number): { put: Note[]; drop: Note[] } {
  const put: Note[] = [];
  const drop = mine.filter((n) => (r.gone?.[n.id] ?? -1) >= edited(n));
  for (const n of r.notes ?? []) {
    const old = mine.find((x) => x.id === n.id);
    if (old ? edited(n) <= edited(old) : (gone[n.id] ?? -1) >= edited(n)) continue;
    put.push({ ...n, doc });
    // Written on two devices that did not know of each other: nothing that someone has written is lost.
    if (old && edited(old) > seen && old.text !== n.text) put.push({ ...old, id: newId(), edited: undefined, open: undefined });
  }
  return { put, drop };
}

/** The one of my documents that goes with each text: the last one that was opened, if it is there twice. */
function chosen(): Map<string, DocMeta> {
  const out = new Map<string, DocMeta>();
  for (const d of library.get().docs) {
    const o = d.print && out.get(d.print);
    if (d.print && !d.waiting && (!o || (d.openedAt ?? 0) > (o.openedAt ?? 0))) out.set(d.print, d);
  }
  return out;
}

/** Documents from before this was noted down learn what text they are and when they were last read. */
async function prepare() {
  for (const { id } of library.get().docs.filter((d) => !d.waiting && (!d.print || (!d.stop && d.progress > 0.003)))) {
    const d = library.get().docs.find((x) => x.id === id);
    const [own, c] = d ? [await getContent(id), await contentOf(d)] : [];
    if (!d || !own || !c) continue;
    const print = printOf(own);
    const stop = stopOf(d, c);
    await update(id, (x) => ({ print, ...(!x.stop && x.progress > 0.003 && stop && { stop: { ...stop, at: x.openedAt ?? x.addedAt, old: true } }) }));
    // A library of hundreds of books must not stop the page.
    await new Promise((r) => setTimeout(r));
  }
}

/** Another device went on with this book. */
async function move(d: DocMeta, s: NonNullable<Carried['stop']>) {
  const { by, progress, page: _, done, ...stop } = s;
  const open = player.get().doc?.id === d.id;
  const c = open ? player.get().content : await contentOf(d);
  const seat = c && seatAt(d, c, stop);
  if (!seat) return;
  // What is being heard here is the last thing read, and it is not taken away from whoever is listening.
  if (open && player.get().playing) return arrive(stop, by ?? '');
  const was = d.stop && d.progress > 0.003 && c && far(d, c, d.stop, stop) ? { by: by ?? '', back: d.stop } : undefined;
  await update(d.id, (x) => ({
    ...seat, stop, within: undefined, last: done ? undefined : { ...stop, at: stop.at }, finishedAt: done || undefined, progress: done ? 1 : (seat.progress ?? progress),
    openedAt: Math.max(x.openedAt ?? 0, stop.at), ...(!open && { came: was }),
  }));
  if (open && !done) arrive(stop, by ?? '');
}

async function apply(d: DocMeta, r: Carried, seen: number) {
  if (r.stop && (!d.stop || later(r.stop, { ...d.stop, progress: d.progress }))) await move(d, r.stop);
  const has = new Set((d.marks ?? []).map((m) => m.id));
  const gone = (m: Mark) => Math.max(r.gone?.[m.id] ?? -1, library.get().docs.find((x) => x.id === d.id)?.gone?.[m.id] ?? -1) >= m.at;
  const more = (r.marks ?? []).filter((m) => !has.has(m.id) && !gone(m));
  if (more.length || (d.marks ?? []).some(gone)) await update(d.id, (x) => ({ marks: [...(x.marks ?? []).filter((m) => !gone(m)), ...more] }));
  const mine = ofDoc(d.id);
  // One that is already in another document of mine with the same text stays there.
  const taken = new Set(notes.get().list.filter((n) => n.doc !== d.id).map((n) => n.id));
  const { put, drop } = blend(d.id, mine, { ...r, notes: r.notes?.filter((n) => !taken.has(n.id)) }, d.gone ?? {}, seen);
  if (!put.length && !drop.length) return;
  const out = new Set([...put, ...drop].map((n) => n.id));
  notes.set((s) => ({ list: [...s.list.filter((n) => !out.has(n.id)), ...put] }));
  await Promise.all([putNotes(put), deleteNotes(drop.map((n) => n.id))]);
  // The others stop reading from here what was closed there.
  if (d.told) void syncNotes(d.id, true);
}

// When

const MANY = 40;
let again = false;
/** What the server had from the others the last time. */
let seen = '';

export async function run(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  const s = syncServer();
  if (!s || !library.get().loaded) return;
  if (syncing.get().busy) return void (again = true);
  syncing.set({ busy: true });
  const rev = `${s.id} ${status.get().info!.sync!.rev}`;
  try {
    await prepare();
    let st: Synced = (await getSynced(s.id)) ?? { id: s.id, group: '', since: 0, at: 0, has: {} };
    const here = chosen();
    const live = new Set([...here.values()].map((d) => d.id));
    st.has = Object.fromEntries(Object.entries(st.has).filter(([id]) => live.has(id)));
    const facts = (id: string) => factsOf(library.get().docs.find((d) => d.id === id)!, ofDoc(id));
    const differs = (id: string) => String(facts(id)) !== String(st.has[id]);
    let todo = [...here.values()].map((d) => d.id).filter(differs);
    for (let more = rev !== seen; more || todo.length; ) {
      const by = Math.round(skew(s.token!));
      const batch = todo.slice(0, MANY).flatMap((id) => library.get().docs.find((d) => d.id === id && d.print) ?? []);
      const sent = new Map(batch.map((d) => [d.id, facts(d.id)]));
      const started = Date.now();
      const r = await swapBooks(s, {
        group: st.group,
        since: st.since,
        want: batch.filter((d) => !st.has[d.id]).map((d) => d.print!),
        books: Object.fromEntries(batch.map((d) => [d.print!, timed(packed(d, ofDoc(d.id), st.has[d.id]), by)] as const).filter(([, x]) => Object.keys(x).length)),
      });
      if (syncServer()?.id !== s.id) return;
      if (st.group && r.group !== st.group) {
        // Another group knows nothing of what was told to the one before.
        st = { ...st, group: r.group, since: 0, at: 0, has: {} };
        todo = [...live];
        more = true;
        continue;
      }
      for (const [id, f] of sent) st.has[id] = f;
      const now = chosen();
      for (const [print, x] of Object.entries(r.books)) {
        const d = now.get(print);
        if (!d) continue;
        const clean = !differs(d.id);
        await apply(d, timed(x, -by), st.at);
        if (clean && library.get().docs.some((y) => y.id === d.id)) st.has[d.id] = facts(d.id);
      }
      st = { ...st, group: r.group, since: r.rev, at: r.more ? st.at : started };
      await putSynced(st);
      todo = todo.slice(MANY);
      more = r.more;
    }
    seen = rev;
    syncing.set({ at: Date.now(), problem: false });
  } catch (e) {
    // It goes the next time that the server is seen.
    if (!(e instanceof ServerError)) console.error(e);
    syncing.set({ problem: true });
    if (e instanceof ServerError && e.status === 409) void refreshServer();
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

