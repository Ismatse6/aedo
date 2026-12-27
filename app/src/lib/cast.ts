import { getCast, putCast } from './db';
import { pieces } from './dialogue';
import { baseLang } from './lang';
import { Store } from './store';
import type { Block, Cast, Character, DocContent, Saved, Segment, Talk, Voice, VoiceRef } from './types';

/**
 * A novel read with a voice for each character. The server finds out who says each thing; here it is kept, each one is
 * given a voice, and the paragraphs are divided between who speaks and who tells.
 */

/** Those who are not in the list: whoever tells the story, some man and some woman. */
export const NARRATOR = -1;
export const MAN = -2;
export const WOMAN = -3;

/** The dialogues are recognised by the marks of a Spanish book. */
export const mayCast = (lang: string) => baseLang(lang) === 'es';
export const castKey = (doc: string, to?: string) => `${doc}:${to ?? ''}`;
export const turnKey = (chapter: number, block: number, turn: number) => `${chapter}:${block}:${turn}`;

// Who says each thing

function talkOf(b: Block, chapter: number, n: number, cast: Cast): Talk[] | undefined {
  if (b.raw || b.type === 'code' || b.type[0] === 'h') return undefined;
  const parts: Talk[] = b.talk ?? pieces(b.text);
  if (!parts.some((p) => p.turn !== undefined)) return undefined;
  const row = cast.who[chapter]?.[n];
  return parts.map(({ from, to, turn }) => {
    if (turn === undefined) return { from, to };
    const fixed = cast.fixed[turnKey(chapter, n, turn)];
    const [who, sure] = fixed !== undefined ? [fixed, 1] : (row?.[turn] ?? []);
    return { from, to, turn, ...(who !== undefined && { who, sure: !!sure }) };
  });
}
const alike = (a?: Talk[], b?: Talk[]) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x.who === b[i].who && x.sure === b[i].sure && x.from === b[i].from && x.to === b[i].to));

/** The text with what is known of who speaks. The chapters where nothing changes are the same as before. */
export function dress(c: DocContent, cast: Cast): DocContent {
  return {
    ...c,
    cast,
    chapters: c.chapters.map((ch, i) => {
      let changed = false;
      const blocks = ch.blocks.map((b, n) => {
        const talk = talkOf(b, i, n, cast);
        if (alike(talk, b.talk)) return b;
        changed = true;
        return { ...b, talk };
      });
      return changed ? { ...ch, blocks } : ch;
    }),
  };
}

/** The text as it was, for a single voice. */
export function undress({ cast: _, ...c }: DocContent): DocContent {
  return { ...c, chapters: c.chapters.map((ch) => (ch.blocks.some((b) => b.talk) ? { ...ch, blocks: ch.blocks.map(({ talk: _t, ...b }) => b) } : ch)) };
}

// With what voice

/** Who has the voice of a sentence. The story may be told by one of the characters. */
export const speakerOf = (cast: Cast, s?: Segment): number => (s?.said?.turn === undefined || s.said.who === undefined || s.said.who === NARRATOR ? (cast.narrator ?? NARRATOR) : s.said.who);

/**
 * The voice of a sentence when `main` is the narrator. The voices of the device read everything on their own, and a
 * download has those it was made with.
 */
export function voiceBy(cast: Cast | undefined, s: Segment, main: VoiceRef, saved?: Saved): VoiceRef {
  if (!cast || main.source === 'device') return main;
  const own = saved?.voices && saved.voice.engine === main.engine && saved.voice.id === main.id ? saved.voices : cast.voices[main.engine];
  const v = own?.[speakerOf(cast, s)];
  return v && v.id !== main.id ? { ...main, id: v.id } : main;
}

const tones = (a: number, b: number) => Math.abs(12 * Math.log2(a / b));
/** How easy it is to take one voice for the other, from 0 to 1. */
function near(a: Voice, b: Voice): number {
  if (a.id === b.id) return 1;
  const apart = tones(a.hz ?? 150, b.hz ?? 150);
  return a.of === b.of ? 0.55 - Math.min(0.3, apart * 0.08) : 0.3 * Math.max(0, 1 - apart / 4);
}
/** How badly a voice suits someone. */
function misfit(v: Voice, p: Pick<Character, 'gender' | 'age'>): number {
  const ages = v.ages ?? [2];
  const at = ages.indexOf(p.age);
  // The voices of children are high ones, of a woman, for boys too.
  if (v.gender !== p.gender && !(p.age === 0 && at >= 0)) return Infinity;
  return at >= 0 ? at * 0.2 : 0.8 + 0.3 * Math.min(...ages.map((a) => Math.abs(a - p.age)));
}

/**
 * Gives a voice to whoever has none, among those that suit them and as different as possible from the ones they will be
 * heard with. Those already given stay, or the book would change its voices halfway.
 */
export function fill(cast: Cast, main: VoiceRef | null, all: Voice[] = []): Cast {
  const list = all.filter((v) => v.engine === main?.engine);
  if (!main || main.source === 'device' || !list.length) return cast;
  const old = cast.voices[main.engine] ?? {};
  const teller = cast.narrator;
  const narrator = list.find((v) => v.id === main.id);
  const roles = [...cast.people, { id: MAN, gender: 'm', age: 2 } as const, { id: WOMAN, gender: 'f', age: 2 } as const];
  const weight = (i: number) => 1 / (1 + Math.min(i, 12) * 0.3);
  const next: typeof old = {};
  const taken: { v: Voice; w: number }[] = narrator && teller === null ? [{ v: narrator, w: 1.5 }] : [];
  const give = (id: number, v: Voice, w: number, own?: boolean) => {
    next[id] = { id: v.id, ...(own && { own }) };
    taken.push({ v, w });
  };
  roles.forEach((p, i) => {
    const had = old[p.id];
    // Whoever tells the story has the chosen narrator, if it can be them.
    if (p.id === teller && !had?.own && narrator?.gender === p.gender) return give(p.id, narrator, 1.5);
    const v = had && list.find((x) => x.id === had.id);
    if (v && (had.own || v !== narrator || p.id === teller)) give(p.id, v, weight(i), had.own);
  });
  roles.forEach((p, i) => {
    if (next[p.id]) return;
    const cost = (v: Voice) => misfit(v, p) + taken.reduce((n, x) => n + x.w * near(v, x.v), 0) * (0.5 + weight(i));
    const best = list.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    if (cost(best) < Infinity) give(p.id, best, weight(i));
  });
  return JSON.stringify(next) === JSON.stringify(old) ? cast : { ...cast, voices: { ...cast.voices, [main.engine]: next } };
}

/** The voice the person gives to someone. */
export const give = (cast: Cast, engine: string, who: number, id: string): Cast => ({ ...cast, voices: { ...cast.voices, [engine]: { ...cast.voices[engine], [who]: { id, own: true } } } });

/**
 * Another analysis numbers the characters in its own way: the same ones keep what the person decided. Whoever it has
 * not found this time stays too, if the person had decided something about them.
 */
export function renumber(old: Cast, found: Character[]): Pick<Cast, 'people' | 'fixed' | 'voices'> {
  const people = [...found];
  const to = new Map<number, number>([NARRATOR, MAN, WOMAN].map((n) => [n, n]));
  const names = (p: Character) => [p.name, ...p.others].map((x) => x.toLowerCase());
  for (const p of old.people) {
    const same = people.find((q) => q.name.toLowerCase() === p.name.toLowerCase()) ?? people.find((q) => names(q).some((n) => names(p).includes(n)));
    if (same && ![...to.values()].includes(same.id)) to.set(p.id, same.id);
    else if (Object.values(old.fixed).includes(p.id) || Object.values(old.voices).some((by) => by[p.id]?.own)) {
      to.set(p.id, people.length);
      people.push({ ...p, id: people.length });
    }
  }
  return {
    people,
    fixed: Object.fromEntries(Object.entries(old.fixed).flatMap(([k, who]) => (to.has(who) ? [[k, to.get(who)!]] : []))),
    voices: Object.fromEntries(Object.entries(old.voices).map(([e, by]) => [e, Object.fromEntries(Object.entries(by).flatMap(([who, v]) => (v.own && to.has(Number(who)) ? [[to.get(Number(who))!, v]] : [])))])),
  };
}

/** How many speeches each one has. */
export function countLines(cast: Cast): Map<number, number> {
  const out = new Map<number, number>();
  for (const [c, blocks] of Object.entries(cast.who))
    for (const [b, row] of Object.entries(blocks))
      row.forEach(([who], turn) => {
        const by = cast.fixed[turnKey(Number(c), Number(b), turn)] ?? who;
        out.set(by, (out.get(by) ?? 0) + 1);
      });
  return out;
}

// Keeping it

/** The last one that changed, for whoever is showing it or reading it. */
export const changed = new Store<{ cast: Cast | null }>({ cast: null });

let queue: Promise<unknown> = Promise.resolve();
/** One change after another: they all start from what is saved. */
export function change(key: string, how: (c: Cast | undefined) => Cast | undefined): Promise<Cast | undefined> {
  const next = queue.then(async () => {
    const old = await getCast(key);
    const cast = how(old);
    if (!cast || cast === old) return old;
    if (!(await putCast(cast))) return undefined;
    changed.set({ cast });
    return cast;
  });
  queue = next.catch(() => {});
  return next;
}
