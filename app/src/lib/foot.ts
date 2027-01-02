import { voiceBy } from './cast';
import { baseLang } from './lang';
import { settings } from './settings';
import { spoken, type SpeakOptions } from './segment';
import { narrators, type Known } from './speech';
import type { Block, DocContent, DocMeta, Feet, Foot, Segment, VoiceRef } from './types';

/**
 * Footnotes. When a file is read each one is kept with the paragraph that calls it, apart from its text: with them or
 * without them, the places of a document are the same. Here they are put in its text, or left out, as the person wants.
 */

/** What to do with those of a document: what was chosen for it, or else what the settings say for its kind. */
export function feetOf(d: Pick<DocMeta, 'form' | 'feet' | 'lang' | 'tongue'>): Feet {
  const s = settings.get();
  const book = d.form === 'book';
  const voice = s.footVoices[baseLang(d.tongue?.on ? d.tongue.to : d.lang)];
  return { mode: d.feet ?? (book ? s.footBooks : s.footPapers), when: s.footWhen, cites: s.skipCites, refs: s.skipRefs && !book, ...(voice && { voice }) };
}
export const sameFeet = (a?: Feet, b?: Feet) => a === b || (!!a && !!b && (['mode', 'when', 'cites', 'refs', 'voice'] as const).every((k) => a[k] === b[k]));

const REFS = /^\W*(?:\d+\.?\s*)?(?:references(?: cited)?|bibliography|works cited|literature cited|referencias(?: bibliogr[áa]ficas)?|bibliograf[íi]a|obras citadas|r[ée]f[ée]rences|bibliographie|literatur(?:verzeichnis)?|bibliografia|refer[êe]ncias(?: bibliogr[áa]ficas)?)\W*$/i;

/** The blocks of a list of references: from its heading to the next one that is not below it. */
function refsIn(title: string, blocks: Block[]): Set<number> {
  const out = new Set<number>();
  let level = REFS.test(title) ? '' : undefined;
  blocks.forEach((b, i) => {
    if (b.type[0] === 'h') {
      if (REFS.test(b.text)) level = b.type;
      else if (level && b.type <= level) level = undefined;
    }
    if (level !== undefined) out.add(i);
  });
  return out;
}

const WHERE = /^\W*(?:ib[íi]d(?:em)?|[íi]dem|[íi]d\.|op\. ?cit|loc\. ?cit|vid\.|v[ée]ase|cfr?\.|see\b|voir\b|vgl\.|apud\b)/iu;
const SIGNS = /\b(?:pp?|p[áa]gs?|vols?|t|n[úu]ms?|nos?|eds?|trad|coord|cap|ch|fols?|ff|ss|arts?)\.|\bn\.º|\b(?:1[4-9]|20)\d\d\b|\bdoi\b|https?:|\bop\. ?cit|\bib[íi]d|§|\bsect?\.|(?<!\p{L})[ivxlc]+[.,] ?\d+/giu;
/** Words that tell something. In a title there may be one; in an explanation there are several. */
const TELLS = /(?<![\p{L}\p{N}])(?:es|son|era|eran|fue|fueron|ser|est[áa]n?|estaba|ha|han|hab[íi]an?|hay|puede|pueden|pod[íi]a|debe|dice|dicen|afirma|se[ñn]ala|born|died|naci[óo]|muri[óo]|nacid[oa]|fallecid[oa]|sostiene|parece|significa|refiere|trata|se|no|que|porque|aunque|pero|cuando|como|donde|este|esta|esto|ese|esa|aqu[íi]|yo|nos|le|les|lo|is|are|was|were|be|been|has|have|had|can|could|may|might|will|would|does|did|not|that|which|because|although|but|when|where|we|it|this|these|those|here|they|he|she|means|says)(?![\p{L}\p{N}])/giu;

/** A note that only says where something comes from: "Ibíd., p. 34", "García, Historia de Roma, Madrid, 1998". It is a guess. */
export function onlyCites(text: string): boolean {
  const t = text.trim();
  // What is in quotation marks is the title of an article, or what was quoted.
  const bare = t.replace(/«[^»]{0,200}»|“[^”]{0,200}”|"[^"]{0,200}"/g, ' ');
  const signs = t.match(SIGNS)?.length ?? 0;
  const tells = bare.match(TELLS)?.length ?? 0;
  if (WHERE.test(t)) return t.length < 60 ? tells <= 1 : signs > 0 && tells <= 1 + t.length / 250;
  return signs > 0 && t.length < 900 && tells <= Math.min(signs - 1, t.length / 120);
}

/** The text of a document with the notes that are going to be read, and none of the others. What does not change is the same as before. */
export function withFeet(c: DocContent, d: Parameters<typeof feetOf>[0], feet: Feet | null = feetOf(d)): DocContent {
  // As it was before there were notes, to find what was noted down then.
  if (!feet) return c.chapters.some((ch) => ch.blocks.some((b) => b.foot)) ? { ...c, chapters: c.chapters.map((ch) => ({ ...ch, blocks: ch.blocks.map(({ foot: _, ...b }) => b) })) } : c;
  let any = false;
  const chapters = c.chapters.map((ch) => {
    const refs = feet.refs ? refsIn(ch.title, ch.blocks) : undefined;
    let changed = false;
    const blocks = ch.blocks.map((b, i) => {
      if (b.foot?.length || b.apart) any = true;
      const mute = !!b.apart || !!refs?.has(i);
      if (!b.foot && !mute) return b;
      changed = true;
      const { foot, ...rest } = b;
      const calls = (foot ?? []).flatMap((f): [number, number][] => (f.mark ? [[f.at - f.mark, f.at]] : []));
      const kept: Foot[] = feet.mode === 'off' || mute ? [] : (foot ?? []).map((f, nth) => ({ ...f, nth, ...(feet.when === 'sentence' && { soon: true }) })).filter((f) => !f.raw && !(feet.cites && onlyCites(f.text)));
      return { ...rest, ...(kept.length && { foot: kept }), ...(calls.length && { calls }), ...(mute && { mute: true }) };
    });
    return changed ? { ...ch, blocks: blocks as Block[] } : ch;
  });
  return { ...c, chapters, feet: any ? feet : undefined };
}

/** Where the notes are written again in the chapter that calls them, as in many free books: there they would be seen twice. */
export function twice(blocks: Block[]): Set<number> {
  const out = new Set<number>();
  const shown = blocks.flatMap((b) => (b.foot ?? []).map((f) => f.text)).join('\n');
  if (!shown) return out;
  const end = (b: Block) => b.text.replace(/[\s↩↑⏎⮐^←↵\])\ufe0e\ufe0f]+$/u, '').replace(/\s+/g, ' ').slice(-40);
  blocks.forEach((b, i) => b.apart && end(b).length > 3 && shown.includes(end(b).replace(/^[\s[(]*\d+[\s\])]*/, '')) && out.add(i));
  // And the heading over them.
  for (let i = blocks.length - 2; i >= 0; i--) if (blocks[i].apart && out.has(i + 1) && blocks[i].text.length < 40) out.add(i);
  return out;
}

// With what voice

/** Of those that would do, the clearest next to the others. */
const FIRST = ['anite', 'demodoco'];

/** The voice of the notes when this one tells the rest: the chosen one, or a woman for a man and the other way round. */
export function otherVoice(teller: VoiceRef, chosen?: string, list = narrators()): string | undefined {
  const of = list.filter((v) => v.engine === teller.engine);
  const [engine, ...id] = chosen?.split('|') ?? [];
  if (engine === teller.engine && of.some((v) => v.id === id.join('|'))) return id.join('|');
  // That of a character may be that of a narrator, higher or lower.
  const me = of.find((v) => v.id === teller.id) ?? of.find((v) => v.id === teller.id.split('~')[0]);
  if (me?.gender !== 'f' && me?.gender !== 'm') return;
  const rank = (v: Known) => (v.lang === me.lang ? 0 : 10) + (FIRST.includes(v.id) ? 0 : 1);
  return of.filter((v) => (v.gender === 'f' || v.gender === 'm') && v.gender !== me.gender && baseLang(v.lang) === baseLang(me.lang)).sort((a, b) => rank(a) - rank(b))[0]?.id;
}

/** The voice of a sentence, when `main` is the narrator. */
export function voiceIn(c: DocContent | null, s: Segment, main: VoiceRef, d?: Pick<DocMeta, 'saved'>): VoiceRef {
  const v = voiceBy(c?.cast, s, main, d?.saved);
  if (s.foot === undefined || c?.feet?.mode !== 'other' || main.source === 'device') return v;
  const pinned = d?.saved?.foot && d.saved.voice.engine === main.engine && d.saved.voice.id === main.id ? d.saved.foot : undefined;
  const id = pinned ?? otherVoice(v, c.feet.voice);
  return id && id !== v.id ? { ...main, id } : v;
}

/** What is said of a sentence. A note is only announced when nothing else tells that it is one. */
export function saidOf(c: DocContent | null, s: Segment, main: VoiceRef, o: SpeakOptions, d?: Pick<DocMeta, 'saved'>): string {
  return s.label && voiceIn(c, s, main, d).id !== voiceBy(c?.cast, s, main, d?.saved).id ? '' : spoken(s, o);
}
