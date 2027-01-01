import { castKey, change, changed, fill, give, mayCast, renumber, turnKey } from './cast';
import { getCast, getContent, getTexts } from './db';
import { pieces } from './dialogue';
import { t } from './i18n';
import { library, toast } from './library';
import { follows } from './offline';
import { player, reseat } from './player';
import { collectText, dropText, moveText, orderCast, ServerError, type CastItem, type CastOrder } from './server';
import { activeServer, settings } from './settings';
import { refreshServer, status, voiceOf } from './speech';
import { Store } from './store';
import { aborted, faceOf, follow, isWhole, merge, pause, shownIn, translating, turned, turningOf, unfollow, type Going } from './tongue';
import type { Cast, DocContent, DocMeta } from './types';

/**
 * Finding out who speaks in a novel. The server reads it all to know its characters, and then goes scene by scene,
 * starting where the reading is. What arrives is used at once; meanwhile the narrator reads the rest.
 */
type Casting = Going<'translating' | 'meeting' | 'sharing' | 'queued' | 'waiting' | 'off' | 'failed'>;
/** How each analysis is going: there may be several, and each one is seen in its book. */
export const casting = new Store<Record<string, Casting | undefined>>({});

const running = new Map<string, { ctl: AbortController; at: [number, number]; done: Promise<void> }>();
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
export const analyse = (d: DocMeta, again = false) => analyseIn(d.id, shownIn(d), again);

/** Starts it, or goes on with it, in this language and no other: without one, that of the original. `again`: from the beginning. */
export async function analyseIn(id: string, to: string | undefined, again = false): Promise<void> {
  const key = castKey(id, to);
  if (again) stop(key);
  const old = running.get(key);
  if (old) return old.done;
  const d = docOf(id);
  if (!d) return;
  const ctl = new AbortController();
  const p = player.get();
  const here = p.doc?.id === id ? ([p.chapter, p.segments[p.index]?.block ?? 0] as [number, number]) : ([d.position.chapter, 0] as [number, number]);
  const job = { ctl, at: here, done: Promise.resolve() };
  running.set(key, job);
  job.done = run(d, to, key, job, again).finally(() => running.get(key) === job && running.delete(key));
  return job.done;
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

async function run(d: DocMeta, to: string | undefined, key: string, job: { ctl: AbortController; at: [number, number] }, again: boolean) {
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
    if (c && !c.done && !again) return { ...c, at: c.at || start, paused: undefined };
    return { ...(c ?? { key, doc: d.id, people: [], narrator: null, who: {}, fixed: {}, voices: {}, on: false }), at: start, done: undefined, paused: undefined, renew: true };
  });
  if (!rec && !signal.aborted) casting.set({ [key]: undefined });
  if (!rec || signal.aborted) return;
  const tag = rec.at;
  let fresh = !!rec.renew;
  // Half a translation would be half a novel.
  if (to && !(await isWhole(d.id, to))) {
    const tell = () => {
      const x = turningOf(d.id, to);
      if (x) say(x.state === 'off' || x.state === 'queued' || x.state === 'waiting' ? x.state : 'translating', { done: x.done, total: x.total });
    };
    const off = translating.subscribe(tell);
    say('translating');
    try {
      if (!signal.aborted) await Promise.race([follow(d, to, job.at, 'cast'), aborted(signal)]);
    } catch (e) {
      fail(e);
    } finally {
      off();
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
        const before = fresh ? undefined : await getCast(key);
        const known = before && { people: before.people, narrator: before.narrator, who: Object.entries(before.who).flatMap(([c, by]) => Object.entries(by).map(([b, row]) => [Number(c), Number(b), row.map((x) => x[0])] as [number, number, number[]])) };
        await orderCast(s, name, { tag: String(tag), title: d.title, author: d.author ?? '', at: job.at, rev: ++rev, blocks, ...known }, signal);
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
      say(r.state === 'voice' ? 'waiting' : r.state === 'queued' ? 'queued' : fresh ? 'meeting' : 'sharing', { done: r.done, total: r.total });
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
      const cast: Cast = { key, doc: d.id, at, people, narrator, who: {}, fixed: {}, voices: {}, on: first ? !kept : old.on, later: first ? kept || undefined : old.later, ...(old && renumber(old, people)) };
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
