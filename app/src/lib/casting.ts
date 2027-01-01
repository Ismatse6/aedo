import { castKey, change, changed, fill, give, mayCast, renumber, turnKey } from './cast';
import { getCast, getContent, getTexts } from './db';
import { pieces } from './dialogue';
import { t } from './i18n';
import { library, toast } from './library';
import { follows } from './offline';
import { patchDoc, player, reseat } from './player';
import { collectText, dropText, moveText, orderCast, ServerError, type CastItem, type CastOrder } from './server';
import { activeServer, settings } from './settings';
import { refreshServer, status, voiceOf } from './speech';
import { Store } from './store';
import { aborted, faceOf, follow, isWhole, merge, pause, shownIn, translating, turned, turnHow, turningOf, unfollow, type Going } from './tongue';
import type { Cast, DocContent, DocMeta, How } from './types';

/**
 * Finding out who speaks in a novel. The server reads it all to know its characters, and then goes scene by scene,
 * starting where the reading is. What arrives is used at once; meanwhile the narrator reads the rest.
 */
type Casting = Going<'translating' | 'meeting' | 'sharing' | 'queued' | 'waiting' | 'room' | 'paused' | 'off' | 'failed'> & { /** It is still about the translation. */ turning?: boolean };
/** How each analysis is going: there may be several, and each one is seen in its book. */
export const casting = new Store<Record<string, Casting | undefined>>({});

/** `turning`: it waits for the translation into this language. */
interface Job { ctl: AbortController; at: [number, number]; done: Promise<void>; turning?: string }
const running = new Map<string, Job>();
const chore = (key: string) => `c.${key}`;
let rev = Date.now();

const docOf = (id: string) => library.get().docs.find((d) => d.id === id);
export const castOf = (d: DocMeta) => getCast(castKey(d.id, shownIn(d)));
/** It was left halfway. */
export const unfinished = async (id: string, to?: string) => {
  const c = await getCast(castKey(id, to));
  return !!c && !c.done && !c.paused;
};
/** A download has to wait for it. Read with a single voice, there is no need. */
export const awaited = async (id: string, to?: string) => {
  const c = mayCast(to ?? docOf(id)?.lang ?? '') ? await getCast(castKey(id, to)) : undefined;
  return !!c && !c.done && !c.paused && (c.on || !!c.later || !c.people.length);
};

/** The analysis of a document in the language it is shown in. */
export const analyse = (d: DocMeta, again = false, how?: How) => analyseIn(d.id, shownIn(d), again, how);

/** Starts it, or goes on with it, in this language and no other: without one, that of the original. `again`: from the beginning. */
export async function analyseIn(id: string, to: string | undefined, again = false, how?: How): Promise<void> {
  const key = castKey(id, to);
  if (again) stop(key);
  const old = running.get(key);
  if (old) return old.done;
  const d = docOf(id);
  if (!d) return;
  const ctl = new AbortController();
  const p = player.get();
  const here = p.doc?.id === id ? ([p.chapter, p.segments[p.index]?.block ?? 0] as [number, number]) : ([d.position.chapter, 0] as [number, number]);
  const job: Job = { ctl, at: here, done: Promise.resolve() };
  running.set(key, job);
  job.done = run(d, to, key, job, again, how).finally(() => running.get(key) === job && running.delete(key));
  return job.done;
}

/** What to do if its model does not fit in the graphics card. */
export async function castHow(d: DocMeta, how: How) {
  const key = castKey(d.id, shownIn(d));
  const job = running.get(key);
  // What waits for room is still the translation, which has a choice of its own.
  if (job?.turning) {
    turnHow(d.id, job.turning, how);
    if (d.tongue?.to === job.turning) await patchDoc(d.id, { tongue: { ...d.tongue, how } });
    return;
  }
  await change(key, (c) => c && { ...c, how });
  const s = activeServer(settings.get());
  if (job && s?.kind === 'aedo') await moveText(s, chore(key), { at: job.at, whole: true, rev: ++rev, how }).catch(() => {});
}

/** It goes on by itself if it was left halfway. */
export async function goOn(d: DocMeta) {
  if (mayCast(faceOf(d).lang) && (await unfinished(d.id, shownIn(d)))) await analyse(d).catch(() => {});
}

function stop(key: string) {
  running.get(key)?.ctl.abort();
  running.delete(key);
  const s = activeServer(settings.get());
  if (s?.kind === 'aedo') void dropText(s, chore(key)).catch(() => {});
  casting.set({ [key]: undefined });
}

/** The person leaves it for another time. What is known stays. */
export async function giveUp(d: DocMeta) {
  const key = castKey(d.id, shownIn(d));
  stop(key);
  await follows(d.id, shownIn(d), () => change(key, (c) => c && { ...c, paused: true }));
}

/** The document leaves. */
export function abandon(id: string) {
  for (const key of [...running.keys()]) if (key.startsWith(`${id}:`)) stop(key);
}

/** The reading has moved to another chapter: its scenes go first. */
let last = '';
player.subscribe(() => {
  const { doc, chapter, segments, index } = player.get();
  if (!doc) return;
  const key = castKey(doc.id, shownIn(doc));
  const job = running.get(key);
  if (!job || last === `${key} ${chapter}`) return;
  last = `${key} ${chapter}`;
  job.at = [chapter, segments[index]?.block ?? 0];
  const s = activeServer(settings.get());
  if (s?.kind === 'aedo' && status.get().state === 'online') void moveText(s, chore(key), { at: job.at, whole: true, rev: ++rev }).catch(() => {});
});

/** What the server needs to know: each paragraph, with what is said apart from what is told. */
export function blocksOf(c: DocContent): CastOrder['blocks'] {
  return c.chapters.flatMap((ch, i) =>
    ch.blocks.flatMap((b, n): CastOrder['blocks'] => {
      if (b.type === 'code' || !/\p{L}/u.test(b.text)) return [];
      return [[i, n, b.type[0] === 'h' ? [[null, b.text]] : pieces(b.text).map((p) => [p.turn ?? null, b.text.slice(p.from, p.to)])]];
    }),
  );
}

/** How much work it is for the server, in scenes: it reads the novel in stretches, and then shares them out. `cast`: what is already known. */
export function partsOf(blocks: CastOrder['blocks'], cast?: Cast | null): number {
  let [windows, size, talks] = [0, 0, false];
  let [scenes, long, turns, quiet, chapter] = [0, 0, 0, 0, -1];
  let left = false;
  const known = !!cast?.people.length;
  const shut = () => void ((talks || windows < 2) && size && windows++);
  for (const [c, b, parts] of blocks) {
    const length = parts.reduce((n, p) => n + p[1].length, 0);
    const n = new Set(parts.flatMap((p) => (p[0] === null ? [] : [p[0]]))).size;
    if (size + length > 11000 && size) {
      shut();
      [size, talks] = [0, false];
    }
    size += length;
    talks ||= n > 0;
    if (n && (c !== chapter || turns + n > 36 || long + length > 6300 || (long > 4200 && quiet) || quiet > 1500)) {
      scenes += Number(left);
      [long, turns, left, chapter] = [0, 0, false, c];
    }
    quiet = n ? 0 : quiet + length;
    long += length;
    turns += n;
    left ||= n > 0 && !(known && cast!.who[c]?.[b]);
  }
  shut();
  // To read a stretch takes as long as six scenes, and the list of characters, eight.
  return scenes + Number(left) + (known ? 0 : 6 * windows + 8);
}

async function run(d: DocMeta, to: string | undefined, key: string, job: Job, again: boolean, how?: How) {
  const { signal } = job.ctl;
  const say = (state: Casting['state'], more: Partial<Casting> = {}) => {
    const { done, total } = casting.get()[key] ?? { done: 0, total: 0 };
    if (!signal.aborted) casting.set({ [key]: { done, total, state, ...more } });
  };
  const fail = (e: unknown): never => {
    say('failed', { problem: e instanceof ServerError ? e.problem : 'failed', detail: e instanceof ServerError && !/^HTTP|^failed$/.test(e.message) ? e.message : undefined });
    throw e;
  };
  say('meeting', { done: 0, total: 0 });
  // Written down before anything else, to go on from here another day: with the same mark, the server goes on with what it had.
  // Another analysis keeps the one there was until it knows the characters.
  const start = Date.now();
  const rec = await change(key, (c) => {
    if (c && !c.done && !again) return { ...c, at: c.at || start, paused: undefined, how: how ?? c.how };
    return { ...(c ?? { key, doc: d.id, people: [], narrator: null, who: {}, fixed: {}, voices: {}, on: false }), at: start, done: undefined, paused: undefined, renew: true, how: how ?? c?.how };
  });
  if (!rec && !signal.aborted) casting.set({ [key]: undefined });
  if (!rec || signal.aborted) return;
  const tag = rec.at;
  let fresh = !!rec.renew;
  // Half a translation would be half a novel.
  if (to && !(await isWhole(d.id, to))) {
    const tell = () => {
      const x = turningOf(d.id, to);
      if (x) say(x.state === 'working' || x.state === 'resting' || x.state === 'failed' ? 'translating' : x.state, { done: x.done, total: x.total, left: x.left, turning: true });
    };
    const off = translating.subscribe(tell);
    job.turning = to;
    say('translating');
    try {
      if (!signal.aborted) await Promise.race([follow(d, to, job.at, 'cast'), aborted(signal)]);
    } catch (e) {
      fail(e);
    } finally {
      off();
      job.turning = undefined;
      // Nobody else may want all of it.
      if (!running.has(key) || running.get(key) === job) unfollow(d.id, to, 'cast');
    }
  }
  const own = await getContent(d.id);
  if (!own && !signal.aborted) casting.set({ [key]: undefined });
  if (!own || signal.aborted) return;
  say('meeting', { done: 0, total: 0 });
  const content = to ? merge(own, await getTexts(d.id, to)) : own;
  const blocks = blocksOf(content);
  if (!blocks.some((b) => b[2].some((p) => p[0] !== null))) {
    await change(key, (c) => c && { ...c, paused: true });
    fail(new ServerError('failed', t('castNone')));
  }

  let from = 0;
  let orders = 0;
  let mark = '';
  let told = false;
  const name = chore(key);
  while (!signal.aborted) {
    const s = activeServer(settings.get());
    if (s && status.get().state === 'online' && !status.get().info?.cast) fail(new ServerError('failed', t(status.get().info?.texts ? 'castNeeds' : 'castOld')));
    if (s?.kind !== 'aedo' || status.get().state !== 'online') {
      say('off', { problem: status.get().problem ?? 'unreachable' });
      await pause(10000, signal);
      if (status.get().state === 'offline') await refreshServer();
      continue;
    }
    try {
      // The server does one book at a time: first, the one in sight.
      if (!told && player.get().doc?.id === d.id) await moveText(s, name, { at: job.at, whole: true, rev: ++rev }, signal).catch((e: unknown) => { if (!(e instanceof ServerError && e.status === 404)) throw e; });
      told = true;
      const r = await collectText<CastItem>(s, name, from, mark, signal);
      if (signal.aborted) return;
      if (!r || r.tag !== String(tag) || (r.error && !orders)) {
        // It never knew of it, it was restarted, or it failed another day: it goes on from what is here.
        if (++orders > 4) throw new ServerError('failed');
        const last = await getCast(key);
        const before = fresh ? undefined : last;
        const known = before && { people: before.people, narrator: before.narrator, who: Object.entries(before.who).flatMap(([c, by]) => Object.entries(by).map(([b, row]) => [Number(c), Number(b), row.map((x) => x[0])] as [number, number, number[]])) };
        await orderCast(s, name, { tag: String(tag), title: d.title, author: d.author ?? '', at: job.at, rev: ++rev, how: last?.how, blocks, ...known }, signal);
        from = 0;
        continue;
      }
      if (r.error) throw new ServerError('failed', r.error);
      if (r.items.length) {
        orders = 0;
        for (const x of r.items) if (x[0] === 'people') {
          await meet(d, to, key, tag, x[1], x[2]);
          fresh = false;
        }
        const rows = r.items.filter((x) => x[0] === 'who');
        if (rows.length && !(await change(key, (c) => c && share(c, rows)))) return casting.set({ [key]: undefined });
      }
      from = r.next;
      mark = r.mark;
      if (r.over) break;
      say(r.state === 'voice' ? 'waiting' : r.state !== 'working' && r.state !== 'resting' ? r.state : fresh ? 'meeting' : 'sharing', { done: r.done, total: r.total, left: r.left ?? undefined });
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ServerError && ['unreachable', 'busy'].includes(e.problem)) {
        say('off', { problem: e.problem });
        void refreshServer();
        await pause(5000, signal);
        continue;
      }
      void dropText(s, name).catch(() => {});
      fail(e);
    }
  }
  if (signal.aborted) return;
  const s = activeServer(settings.get());
  if (s?.kind === 'aedo') void dropText(s, name).catch(() => {});
  // What was downloaded before follows the voices it has now.
  await switching(d.id, to, () => change(key, (c) => c && { ...c, done: true, on: c.on || !!c.later, later: undefined }), true);
  casting.set({ [key]: undefined });
  toast(t('castReady', { t: d.title }));
}

function share(c: Cast, rows: CastItem[]): Cast {
  const who = { ...c.who };
  for (const x of rows) if (x[0] === 'who') who[x[1]] = { ...who[x[1]], [x[2]]: x[3] };
  return { ...c, who };
}

/** The characters are known: from here on it is read with their voices. With all of it downloaded in a single one, when it is over. */
async function meet(d: DocMeta, to: string | undefined, key: string, at: number, people: Cast['people'], narrator: number | null) {
  if (!people.length) throw new ServerError('failed', t('castNobody'));
  const now = docOf(d.id) ?? d;
  const face = faceOf(turned(now, to));
  const kept = !!now.saved?.done && now.saved.to === to;
  const main = player.get().doc?.id === d.id && player.get().voice ? player.get().voice : voiceOf(face);
  await switching(d.id, to, () =>
    change(key, (old) => {
      const first = !old?.people.length;
      const cast: Cast = { key, doc: d.id, at, people, narrator, who: {}, fixed: {}, voices: {}, on: first ? !kept : old.on, how: old?.how, later: first ? kept || undefined : old.later, ...(old && renumber(old, people)) };
      return fill(cast, main, status.get().cast);
    }),
  );
}

/** Reading it with a single voice or with several divides its sentences in another way. */
const switching = (id: string, to: string | undefined, how: () => Promise<unknown>, anyway?: boolean) => follows(id, to, () => reseat(id, to, how), anyway);

// What the person decides

export const castOn = (d: DocMeta, on: boolean) => {
  const to = shownIn(d);
  return switching(d.id, to, () => change(castKey(d.id, to), (c) => c && { ...c, on, later: undefined }));
};
export const giveVoice = (d: DocMeta, engine: string, who: number, id: string) => follows(d.id, shownIn(d), () => change(castKey(d.id, shownIn(d)), (c) => c && give(c, engine, who, id)));
export const fixTurn = (d: DocMeta, at: { chapter: number; block: number; turn: number }, who: number) =>
  follows(d.id, shownIn(d), () => change(castKey(d.id, shownIn(d)), (c) => c && { ...c, fixed: { ...c.fixed, [turnKey(at.chapter, at.block, at.turn)]: who } }));

export { changed, mayCast };
