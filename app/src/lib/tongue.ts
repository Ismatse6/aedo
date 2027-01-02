import { castKey, changed, dress, mayCast } from './cast';
import { getCast, getContent, getTexts, putTexts, type Translated } from './db';
import { withFeet } from './foot';
import { t } from './i18n';
import { baseLang } from './lang';
import { footStart, noteIn, segmentAt, segmentBlocks } from './segment';
import { collectText, dropText, moveText, orderText, ServerError, type ServerProblem, type TextBlock } from './server';
import { activeServer, settings } from './settings';
import { refreshServer, status } from './speech';
import { Store } from './store';
import type { Block, DocContent, DocMeta, Feet, How, Place, Segment, Stretch } from './types';

/**
 * A document in another language. It is the same one, paragraph by paragraph: the place of the reading, the notes and
 * the bookmarks are those of both. Whoever shows it or reads it aloud uses its `face`, which is either of the two.
 */

export const isTurned = (d?: Pick<DocMeta, 'tongue'> | null) => !!d?.tongue?.on;
/** The language a document is shown in when it is not its own. */
export const shownIn = (d: Pick<DocMeta, 'tongue'>) => (d.tongue?.on ? d.tongue.to : undefined);

/** A document as it is shown in a language, or in its own. */
export const turned = (d: DocMeta, to?: string): DocMeta => ({ ...d, tongue: to ? { voice: undefined, ...(d.tongue?.to === to && d.tongue), to, on: true } : d.tongue && { ...d.tongue, on: false } });

/** What is not worth translating: programs, numbers and ornaments. */
const plain = (b: Pick<Block, 'type' | 'text'>) => b.type === 'code' || !/\p{L}/u.test(b.text);

/** The notes of a paragraph travel as if they were others, with this much added to its number once for each one. */
export const FOOT = 1e6;

export function merge(c: DocContent, texts: Translated[]): DocContent {
  const by = new Map(texts.map((x) => [x.chapter, x]));
  return {
    ...c,
    chapters: c.chapters.map((ch, i) => {
      const got = by.get(i)?.blocks ?? {};
      return {
        title: got[-1] ?? ch.title,
        blocks: ch.blocks.map((b, n): Block => {
          const text = plain(b) ? b.text : got[n];
          const by = (text ?? b.text).length / Math.max(1, b.text.length);
          const foot = b.foot?.map((f, k) => {
            const said = plain({ type: 'p', text: f.text }) ? f.text : got[FOOT * (k + 1) + n];
            // Where the rest of its lines are on the page is no longer known, but they are all of the note.
            const size = (said ?? f.text).length / Math.max(1, f.text.length);
            return { ...f, at: Math.round(f.at * by), text: said ?? f.text, ...(said === undefined && { raw: true }), ...(f.lines && { lines: f.lines.map((l) => ({ ...l, from: Math.floor(l.from * size), to: Math.ceil(l.to * size) })) }) };
          });
          if (foot) b = { ...b, foot };
          if (plain(b)) return b;
          if (text === undefined) return { ...b, raw: true, was: b.text.length };
          // The lines of a printed page are where they were: only an idea of what each one says.
          return { ...b, text, was: b.text.length, ...(b.lines && { lines: b.lines.map((l) => ({ ...l, from: Math.floor(l.from * by), to: Math.ceil(l.to * by) })) }) };
        }),
      };
    }),
  };
}

/** The text of a document as it is shown. `feet`: its notes, if they are not to be as the person wants them today. */
export async function contentOf(d: DocMeta, feet?: Feet | null): Promise<DocContent | undefined> {
  const c = await getContent(d.id);
  if (!c) return c;
  const to = shownIn(d);
  // What arrives while it is being read from the disk would be missed.
  for (;;) {
    const [last, before] = [arrived.get(), changed.get()];
    const [texts, cast] = await Promise.all([to ? getTexts(d.id, to) : undefined, getCast(castKey(d.id, to))]);
    if (arrived.get() !== last || changed.get() !== before) continue;
    const shown = withFeet(texts ? merge(c, texts) : c, d, feet);
    return cast?.on && mayCast(faceOf(d).lang) ? dress(shown, cast) : shown;
  }
}

const sizes = new WeakMap<DocContent, { chars: number; chapterOffsets: number[] }>();
function measure(c: DocContent) {
  let m = sizes.get(c);
  if (!m) {
    let chars = 0;
    const chapterOffsets = c.chapters.map((ch) => {
      const at = chars;
      for (const b of ch.blocks) chars += b.text.length;
      return at;
    });
    sizes.set(c, (m = { chars, chapterOffsets }));
  }
  return m;
}

/** Its card as it is shown: with the language, the voice and the places of the text that is in front. */
export function faceOf(d: DocMeta, c?: DocContent | null): DocMeta {
  const to = shownIn(d);
  const strange = (p?: Place) => !!p && (!!to || !!p.lang);
  const next = !c || !(strange(d.last) || d.marks?.some(strange)) ? d : { ...d, last: d.last && into(d.last, c, d), marks: d.marks?.map((m) => into(m, c, d)) };
  return to ? { ...next, lang: to, voice: d.tongue!.voice, ...(c && measure(c)) } : next;
}

/** Notes down in which of the two texts a place was counted. */
export function stamp<P extends Place>(p: P, c: DocContent, d: DocMeta): P {
  const to = shownIn(d);
  if (!to) return p;
  const size = (b: number) => Math.max(1, c.chapters[p.chapter]?.blocks[b]?.text.length ?? 1);
  return { ...p, lang: to, part: p.from / size(p.block), ...('to' in p && { partTo: (p as unknown as Stretch).to / size((p as unknown as Stretch).last) }) };
}

/** A place for a device that may read the notes in another way: in a note, it is that of the sentence that calls it. */
export function outside<P extends Place>({ after, ...p }: P): Omit<P, 'after'> {
  if (after === undefined) return p;
  const from = Math.max(0, after - 1);
  return { ...p, from, ...(p.part !== undefined && { part: (p.part * from) / Math.max(1, p.from) }) };
}

/**
 * The sentence of a paragraph that begins, or ends, closest to a point. The same sentence is not exactly as far into
 * the paragraph in the two languages, and the one that contains the point could be its neighbour.
 */
export function closest(segs: Segment[], at: number, side: 'from' | 'to' = 'from'): Segment | undefined {
  let best: Segment | undefined;
  for (const s of segs) if (!best || Math.abs(s[side] - at) < Math.abs(best[side] - at)) best = s;
  return best;
}

/** A place counted in one of the texts, in the one that is shown. */
export function into<P extends Place>(p: P, c: DocContent, d: DocMeta): P {
  const to = shownIn(d);
  const blocks = c.chapters[p.chapter]?.blocks ?? [];
  // Counted before its paragraph was translated, it is no longer there.
  const still = (b: number, at: number, share = 0) => Math.abs(share * (blocks[b]?.text.length ?? 0) - at) < 2;
  const s = 'to' in p ? (p as unknown as Stretch) : null;
  if (p.lang === to && (!to || (still(p.block, p.from, p.part) && (!s || still(s.last, s.to, s.partTo))))) return p;
  const lang = to ?? d.lang;
  const near = (b: number, at: number, known: number | undefined, side: 'from' | 'to', past = -1) => {
    const block = blocks[b];
    if (!block) return 0;
    const size = Math.max(1, p.lang ? (known ? Math.round(at / known) : Infinity) : (block.was ?? block.text.length));
    const segs = segmentBlocks([block], lang).filter((s) => s.to > past);
    // In a note: the same one, or else where the text goes on.
    const note = noteIn(size, at);
    const k = note ? (block.foot ?? []).findIndex((f, i) => (f.nth ?? i) === note.nth) : -1;
    if (note && k >= 0) return closest(segs.filter((x) => x.foot === k), footStart(block, k) + note.at, side)?.[side] ?? 0;
    return closest(segs.filter((x) => x.foot === undefined), ((note ? (p.after ?? size) : at) / size) * block.text.length, side)?.[side] ?? 0;
  };
  const { lang: _, part: from, after: __, ...rest } = p;
  const out = { ...rest, from: near(p.block, p.from, from, 'from') } as unknown as P;
  if (s) {
    Object.assign(out, { to: near(s.last, s.to, s.partTo, 'to', s.last === s.block ? out.from : -1) });
    delete (out as unknown as Stretch).partTo;
  }
  return stamp(out, c, d);
}

/** The sentence where the reading is. In a translation, the one kept by its number may be another by now. */
export function seat(d: DocMeta, c: DocContent): DocMeta['position'] {
  const { spot } = d;
  if (!spot || spot.lang !== shownIn(d) || spot.chapter !== d.position.chapter) return d.position;
  const segs = segmentBlocks(c.chapters[spot.chapter]?.blocks ?? [], shownIn(d));
  return { chapter: spot.chapter, segment: segs.length ? segmentAt(segs, into(spot, c, d)) : 0 };
}

// Asking for it

/** How something the server does with the text of a book is going. Without a total, it is not known yet. */
export interface Going<S extends string> { done: number; total: number; state: S; problem?: ServerProblem; detail?: string; /** Seconds until it ends, if there is a way to know. */ left?: number }
type Turning = Going<'working' | 'resting' | 'queued' | 'waiting' | 'room' | 'paused' | 'off' | 'failed'>;
const chore = (id: string, to: string) => `t.${to}.${id}`;
/** What each translation is doing. There may be several at once: a download, the characters of another book. */
export const translating = new Store<Record<string, Turning | undefined>>({});
export const turningOf = (id: string, to?: string) => (to ? translating.get()[chore(id, to)] : undefined);
/** Paragraphs that have just arrived. */
export const arrived = new Store<{ id: string; to: string; blocks: TextBlock[] }>({ id: '', to: '', blocks: [] });

/** The languages the server in use translates into. */
export const canTurn = () => (status.get().state === 'online' ? (status.get().info?.translate ?? []) : []);

/** Who wants it: the reading, only what comes next; a download, the analysis of its characters, or the person, all of it. */
type Reason = 'read' | 'save' | 'cast' | 'whole';
interface Follower { ctl: AbortController; why: Set<Reason>; at: [number, number]; /** The server knows the two above. */ told: boolean; how?: How; done: Promise<void> }
/** Two changes sent in a row can arrive the other way round: the server keeps the newest. */
let rev = Date.now();
const followers = new Map<string, Follower>();

function missing(c: DocContent, texts: Translated[]): TextBlock[] {
  const by = new Map(texts.map((x) => [x.chapter, x.blocks]));
  const out: TextBlock[] = [];
  c.chapters.forEach((ch, i) => {
    const got = by.get(i) ?? {};
    if (ch.title && got[-1] === undefined && /\p{L}/u.test(ch.title)) out.push([i, -1, ch.title]);
    ch.blocks.forEach((b, n) => {
      if (got[n] === undefined && !plain(b)) out.push([i, n, b.text]);
      b.foot?.forEach((f, k) => {
        if (got[FOOT * (k + 1) + n] === undefined && !plain({ type: 'p', text: f.text })) out.push([i, FOOT * (k + 1) + n, f.text]);
      });
    });
  });
  return out;
}

/** Also when it was cancelled before looking. */
export const aborted = (signal: AbortSignal) => new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener('abort', () => done(), { once: true })));

export const isWhole = async (id: string, to: string) => {
  const c = await getContent(id);
  return !!c && !missing(c, await getTexts(id, to)).length;
};

/** Some of its notes were found after their paragraphs had been translated. */
export const lacksNotes = async (id: string, to: string) => {
  const c = await getContent(id);
  const left = c ? missing(c, await getTexts(id, to)) : [];
  const texts = new Set(left.map(([ch, b]) => `${ch}.${b}`));
  return left.some(([ch, b]) => b >= FOOT && !texts.has(`${ch}.${b % FOOT}`));
};

const whole = (f: Follower) => (['save', 'cast', 'whole'] as const).some((why) => f.why.has(why));

/** Brings the translation as the server makes it, from where the reading is, until all of it is here or nobody wants it. */
export function follow(d: DocMeta, to: string, at: [number, number], why: Reason = 'read'): Promise<void> {
  const key = chore(d.id, to);
  const how = d.tongue?.to === to ? d.tongue.how : undefined;
  const old = followers.get(key);
  if (old) {
    old.how = how ?? old.how;
    const more = !old.why.has(why);
    old.why.add(why);
    // A download does not take away the place of whoever is reading.
    if (more || why === 'read') tell(key, old, why === 'read' ? at : old.at, more);
    return old.done;
  }
  const f: Follower = { ctl: new AbortController(), why: new Set([why]), at, told: false, how, done: Promise.resolve() };
  followers.set(key, f);
  f.done = bring(d, to, f).finally(() => followers.get(key) === f && followers.delete(key));
  return f.done;
}

/** Tells the server what goes first. If it does not hear, `bring` tells it again. */
function tell(name: string, f: Follower, at: [number, number], anyway = false) {
  if (!anyway && f.told && f.at[0] === at[0] && f.at[1] === at[1]) return;
  f.at = at;
  f.told = false;
  const s = activeServer(settings.get());
  if (s?.kind !== 'aedo' || status.get().state !== 'online') return;
  void moveText(s, name, { at, whole: whole(f), rev: ++rev, how: f.how }).then(() => (f.told ||= f.at === at), () => {});
}

/** What to do if its model does not fit in the graphics card. */
export function turnHow(id: string, to: string, how: How) {
  const key = chore(id, to);
  const f = followers.get(key);
  if (!f) return;
  f.how = how;
  tell(key, f, f.at, true);
}

/** The reading has moved: what comes next there goes first. `now`: it is waiting for it. */
export function look(id: string, to: string, at: [number, number], now = false) {
  const key = chore(id, to);
  const f = followers.get(key);
  // The server goes well ahead: there is no need to tell it every paragraph.
  if (f && (now || f.at[0] !== at[0] || at[1] < f.at[1] || at[1] >= f.at[1] + 3)) tell(key, f, at);
}

/** Someone no longer needs it. It goes on if there is anyone else. */
export function unfollow(id: string, to: string, why: Reason) {
  const key = chore(id, to);
  const f = followers.get(key);
  if (!f?.why.delete(why)) return;
  if (f.why.size) return tell(key, f, f.at, true);
  f.ctl.abort();
  followers.delete(key);
  translating.set({ [key]: undefined });
  // What has been translated is already here, and the server frees its graphics card.
  drop(key);
}

const drop = (name: string) => {
  const s = activeServer(settings.get());
  if (s?.kind === 'aedo') void dropText(s, name).catch(() => {});
};

/** The document leaves: nobody goes on with any of its translations. */
export function abandon(id: string) {
  for (const [key, f] of followers)
    if (key.endsWith(`.${id}`)) {
      f.ctl.abort();
      followers.delete(key);
      translating.set({ [key]: undefined });
      drop(key);
    }
}

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const end = () => {
      clearTimeout(timer);
      off();
      signal.removeEventListener('abort', end);
      done();
    };
    const timer = setTimeout(end, ms);
    // Back at home, there is no need to wait.
    const off = status.subscribe(() => status.get().state === 'online' && end());
    signal.addEventListener('abort', end);
  });

async function bring(d: DocMeta, to: string, f: Follower) {
  const { signal } = f.ctl;
  const c = await getContent(d.id);
  if (!c) return;
  const name = chore(d.id, to);
  const all = missing(c, []).reduce((n, b) => n + b[2].length, 0);
  const size = new Map(missing(c, []).map((b) => [`${b[0]}:${b[1]}`, b[2].length]));
  let left = missing(c, await getTexts(d.id, to));
  let from = 0;
  let orders = 0;
  let mark = '';
  const say = (state: Turning['state'], more: Partial<Turning> = {}) => {
    if (!signal.aborted) translating.set({ [name]: { total: all, done: all - left.reduce((n, b) => n + b[2].length, 0), state, ...more } });
  };
  while (left.length && !signal.aborted) {
    const s = activeServer(settings.get());
    if (s && status.get().state === 'online' && !canTurn().includes(to)) {
      // Waiting would not help, and other downloads may be behind this one.
      const why = t(status.get().info?.texts ? 'turnNeeds' : 'turnOld');
      say('failed', { problem: 'failed', detail: why });
      throw new ServerError('failed', why);
    }
    if (s?.kind !== 'aedo' || status.get().state !== 'online') {
      say('off', { problem: status.get().problem ?? 'unreachable' });
      await pause(10000, signal);
      if (status.get().state === 'offline') await refreshServer();
      continue;
    }
    try {
      if (['off', undefined].includes(translating.get()[name]?.state)) say('working');
      // It may be at it since another day: first, where the reading is now.
      if (!f.told) {
        const { at } = f;
        const all = whole(f);
        const known = await moveText(s, name, { at, whole: all, rev: ++rev, how: f.how }, signal).then(() => true, (e) => { if (e instanceof ServerError && e.status === 404) return false; throw e; });
        f.told = f.at === at && whole(f) === all;
        if (!known) from = 0;
      }
      const r = await collectText(s, name, from, mark, signal);
      if (signal.aborted) break;
      if (!r || r.tag !== to || (r.over && !r.items.length)) {
        // It never knew of it, or it was restarted.
        if (++orders > 4) throw new ServerError('failed');
        const { at } = f;
        const all = whole(f);
        await orderText(s, name, { tag: to, lang: to, title: d.title, author: d.author ?? '', at, whole: all, rev: ++rev, how: f.how, blocks: left }, signal);
        f.told = f.at === at && whole(f) === all;
        from = 0;
        continue;
      }
      if (r.error) throw new ServerError('failed', r.error);
      const items = r.items.filter((b) => size.has(`${b[0]}:${b[1]}`));
      if (items.length) {
        if (!(await putTexts(d.id, to, items))) return;
        orders = 0;
        const here = new Set(items.map((b) => `${b[0]}:${b[1]}`));
        left = left.filter((b) => !here.has(`${b[0]}:${b[1]}`));
        arrived.set({ id: d.id, to, blocks: items });
      }
      from = r.next;
      mark = r.mark;
      say(r.state === 'voice' ? 'waiting' : r.state, { left: r.left ?? undefined });
    } catch (e) {
      if (signal.aborted) break;
      if (e instanceof ServerError && ['unreachable', 'busy'].includes(e.problem)) {
        say('off', { problem: e.problem });
        void refreshServer();
        await pause(5000, signal);
        continue;
      }
      void dropText(s, name).catch(() => {});
      say('failed', { problem: e instanceof ServerError ? e.problem : 'failed', detail: e instanceof ServerError && !/^HTTP|^failed$/.test(e.message) ? e.message : undefined });
      throw e;
    }
  }
  if (!left.length) {
    const s = activeServer(settings.get());
    if (s?.kind === 'aedo') void dropText(s, name).catch(() => {});
    translating.set({ [name]: undefined });
  }
}

/** The language to offer first: that of the person, unless the document already is in it. */
export const wanted = (d: DocMeta, mine: string): string => (baseLang(d.lang) === baseLang(mine) ? (baseLang(mine) === 'en' ? 'es' : 'en') : baseLang(mine));
