import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { duration, langName, t as tr, useT, type Key } from '../lib/i18n';
import { savedChapters } from '../lib/offline';
import { library, toast } from '../lib/library';
import { twice } from '../lib/foot';
import { inOrder, notes, notesOf, notesServer, quoteOf, syncNotes, theirs } from '../lib/notes';
import { pageAt } from '../lib/pages';
import { addMark, away, dropMark, goPlace, goTo, openDoc, patchDoc, player, restoreMark, setArtwork, stayHere, step, stepBlock, toggle, turnTo, CPS, type PlayerState } from '../lib/player';
import { markHere, marksOf, quoteAt } from '../lib/marks';
import { footStart, segmentAt } from '../lib/segment';
import { settings, useSettings } from '../lib/settings';
import { shelf } from '../lib/shared';
import { status } from '../lib/speech';
import { useStore } from '../lib/store';
import { mayScan } from '../lib/scan';
import { into, isTurned, shownIn } from '../lib/tongue';
import { read, reading } from '../lib/waiting';
import type { Block, Cast, DocContent, DocMeta, Note, Place, Segment, Stretch, TheirNote } from '../lib/types';
import { Appearance } from './Appearance';
import { Characters, nameOf, WhoSpeaks } from './Cast';
import { Cover, useCover } from './Cover';
import { Icon, Lyre } from './icons';
import { IconButton, MenuButton, Sheet } from './kit';
import { Jot, openNote, showNotes, writeNote } from './Notes';
import { Download, downloadLabel } from './Download';
import { Details } from './Details';
import { Feet, mayFeet } from './Feet';
import { deleteWithUndo, docMenu } from './Library';
import { bumpRate, PlayerBar, turnText } from './Player';
import { go } from './router';
import { Pages } from './Pages';
import { Turn, useTurning, useTurns } from './Turn';
import { useWord } from './word';

const TAG = { h1: 'h2', h2: 'h3', h3: 'h4', p: 'p', li: 'p', quote: 'blockquote', code: 'pre' } as const;

export type AnyNote = Note | TheirNote;
export const isMine = (n: AnyNote): n is Note => !('by' in n);

/** The notes that can be seen in the open book: mine, and those the others let me read. */
export function useNotes(d: DocMeta): AnyNote[] {
  const mine = useStore(notes, (s) => s.list);
  const his = useStore(theirs, (s) => s);
  const books = useStore(shelf, (s) => s.books);
  const content = useStore(player, (s) => (s.doc?.id === d.id ? s.content : null));
  // They are written on the text or on its translation, and are seen in both.
  return useMemo(
    () => inOrder<AnyNote>([...notesOf(d.id, mine), ...(his.doc === d.id && notesServer(d) ? his.list : [])]).filter((n) => n.place).map((n) => (content ? { ...n, place: into(n.place!, content, d) } : n)),
    [d.id, d.tongue?.on, d.tongue?.to, content, mine, his, books],
  );
}

/** It is not clear who says this. Its question mark is painted, or it would be one more letter of the paragraph. */
function Doubt({ s, name }: { s: Segment; name: string }) {
  const t = useT();
  return <button type="button" className="pin doubt" data-who={s.index} aria-label={t('castDoubt', { n: name })} />;
}

function Pin({ n }: { n: AnyNote }) {
  const t = useT();
  return <button type="button" className={isMine(n) ? 'pin' : 'pin theirs'} data-note={n.id} aria-label={t('noteOpen', { t: n.text.slice(0, 80) })}><Icon name="note" size={14} strokeWidth={2.4} /></button>;
}

const Para = memo(function Para({ block, segs, n, pins, marks, names, again }: { /** It is a note that is already under its paragraph. */ again?: boolean; block: Block; segs: Segment[]; n: number; names?: (who: number) => string; pins?: AnyNote[]; /** Where there are bookmarks in this block. */ marks?: number[] }) {
  const Tag = TAG[block.type];
  const own = segs.filter((s) => s.foot === undefined);
  const out: React.ReactNode[] = [];
  let at = 0;
  const marked = new Set(marks?.map((from) => segs[segmentAt(segs, { block: n, from })]));
  const doubts = new Set<number>();
  for (const s of own) {
    if (s.from > at) out.push(block.text.slice(at, s.from));
    out.push(<span key={s.index} className={block.raw ? 's raw' : 's'} data-s={s.index} data-mk={marked.has(s) || undefined}>{s.text}</span>);
    for (const p of pins ?? []) if (p.place!.to > at && (p.place!.to <= s.to || s === own[own.length - 1])) out.push(<Pin key={p.id} n={p} />);
    // Once for each speech, after the last sentence before a remark cuts it.
    const { turn, who, sure } = s.said ?? {};
    if (names && turn !== undefined && who !== undefined && !sure && !doubts.has(turn) && own[own.indexOf(s) + 1]?.said?.turn !== turn) {
      doubts.add(turn);
      out.push(<Doubt key={`d${turn}`} s={s} name={names(who)} />);
    }
    at = s.to;
  }
  if (at < block.text.length) out.push(block.text.slice(at));
  return (
    <>
      <Tag className={[block.type === 'li' && 'li', again && !pins && !marks && 'again'].filter(Boolean).join(' ') || undefined} data-b={n} data-mark={marked.size > 0 || undefined} dir="auto">{out}</Tag>
      {block.foot?.map((f, k) => <FootNote key={f.nth ?? k} text={f.text} raw={f.raw} start={footStart(block, k)} segs={segs.filter((s) => s.foot === k)} />)}
    </>
  );
});

/** A footnote, under the paragraph that calls it. It is not part of its text: it is not searched, and no notes are written on it. */
function FootNote({ text, start, segs, raw }: { text: string; start: number; segs: Segment[]; raw?: boolean }) {
  const t = useT();
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const s of segs) {
    if (s.label) continue;
    if (s.from - start > at) out.push(text.slice(at, s.from - start));
    out.push(<span key={s.index} className={raw ? 's raw' : 's'} data-s={s.index}>{s.text}</span>);
    at = s.to - start;
  }
  const label = segs.find((s) => s.label);
  return <aside className="foot" aria-label={t('footOne')} dir="auto">{label && <span className="s what" data-s={label.index}>{label.text}</span>}{' '}{out}{text.slice(at)}</aside>;
}

/** The voice goes on meanwhile, and may change chapter. */
function AskWho({ chapter, seg, onClose }: { chapter: number; seg: Segment; onClose: () => void }) {
  const { doc, content } = useStore(player, (s) => s);
  const [all, setAll] = useState(false);
  if (all) return <Characters d={doc!} onClose={onClose} />;
  return <WhoSpeaks d={doc!} chapter={chapter} seg={seg} quote={turnText(content!.chapters[chapter].blocks[seg.block], seg)} onClose={onClose} all={() => setAll(true)} />;
}

export interface Hit { chapter: number; block: number; from: number; to: number }

const plain = new Map<string, string>();
/** Without accents or capitals, and always as long as the original so that the positions still match. */
function fold(s: string): string {
  return s
    .replace(/[^\0-\x7f]/gu, (ch) => {
      let f = plain.get(ch);
      if (f === undefined) {
        f = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
        if (f.length !== ch.length) f = ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
        plain.set(ch, f);
      }
      return f;
    })
    .replace(/[A-Z]+/g, (x) => x.toLowerCase());
}
/** A long book is folded once, not on every key press. */
const folded = new WeakMap<Block, string>();
const hayOf = (b: Block) => {
  let h = folded.get(b);
  if (h === undefined) folded.set(b, (h = fold(b.text.replace(/\n/g, ' '))));
  return h;
};

export function findAll(c: DocContent, q: string): Hit[] {
  const needle = fold(q.trim());
  const out: Hit[] = [];
  if (needle.length < 2) return out;
  c.chapters.forEach((ch, chapter) =>
    ch.blocks.forEach((b, block) => {
      const hay = hayOf(b);
      for (let i = hay.indexOf(needle); i >= 0 && out.length < 2000; i = hay.indexOf(needle, i + needle.length)) out.push({ chapter, block, from: i, to: i + needle.length });
    }),
  );
  return out;
}

/** A DOM range for a stretch of a block, which may cross several sentences. */
function rangeIn(root: Element, block: number, from: number, to: number): Range | null {
  const el = root.querySelector(`[data-b="${block}"]`);
  if (!el) return null;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let at = 0;
  let open = false;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const end = at + n.length;
    if (!open && from < end) {
      r.setStart(n, from - at);
      open = true;
    }
    if (open && to <= end) {
      r.setEnd(n, to - at);
      return r;
    }
    at = end;
  }
  return null;
}

/** The same when it may go over several blocks. */
function stretchIn(root: Element, p: Stretch): Range | null {
  if (p.last === p.block) return rangeIn(root, p.block, p.from, p.to);
  const size = (b: number) => root.querySelector(`[data-b="${b}"]`)?.textContent?.length ?? 0;
  const [a, z] = [rangeIn(root, p.block, p.from, size(p.block)), rangeIn(root, p.last, 0, p.to)];
  if (!a || !z) return null;
  a.setEnd(z.endContainer, z.endOffset);
  return a;
}

/** What is selected, as a stretch of the chapter. */
function selected(root: Element, chapter: number, c: DocContent): { place: Stretch; quote: string } | null {
  const s = getSelection();
  if (!s?.rangeCount || s.isCollapsed) return null;
  const r = s.getRangeAt(0);
  if (!root.contains(r.commonAncestorContainer)) return null;
  const blockOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('[data-b]') ?? null;
  const upTo = (el: Element, n: Node, o: number) => {
    const x = document.createRange();
    x.setStart(el, 0);
    x.setEnd(n, o);
    return x.toString().length;
  };
  const blocks = c.chapters[chapter].blocks;
  const inside = [...root.querySelectorAll('[data-b]')].filter((e) => r.intersectsNode(e));
  if (!inside.length) return null;
  const [a, z] = [blockOf(r.startContainer), blockOf(r.endContainer)];
  const place = { chapter, block: Number((a ?? inside[0] as HTMLElement).dataset.b), from: a ? upTo(a, r.startContainer, r.startOffset) : 0, last: Number((z ?? inside[inside.length - 1] as HTMLElement).dataset.b), to: 0 };
  place.to = z ? upTo(z, r.endContainer, r.endOffset) : blocks[place.last].text.length;
  // Three taps select a paragraph up to the beginning of the next one.
  while (!place.to && place.last > place.block) place.to = blocks[--place.last].text.length;
  const text = blocks[place.block].text;
  while (place.from < text.length && /\s/.test(text[place.from])) place.from++;
  while (place.to > 0 && /\s/.test(blocks[place.last].text[place.to - 1])) place.to--;
  const quote = quoteOf(c, place);
  return quote ? { place, quote } : null;
}
type Picked = ReturnType<typeof selected>;

/** The sentence next to a tap that fell between two lines of a paragraph. */
function nearest(e: { target: EventTarget; clientX: number; clientY: number }) {
  let best: HTMLElement | null = null;
  let least = 24;
  for (const s of (e.target as Element).querySelectorAll<HTMLElement>(':scope > [data-s]'))
    for (const r of s.getClientRects()) {
      const d = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
      if (d < least) [best, least] = [s, d];
    }
  return best;
}

const canHighlight = typeof CSS !== 'undefined' && 'highlights' in CSS;
const mark = (name: string, ranges: (Range | null)[]) => {
  if (!canHighlight) return;
  const ok = ranges.filter((r): r is Range => !!r);
  if (ok.length) CSS.highlights.set(name, new Highlight(...ok));
  else CSS.highlights.delete(name);
};

function Text({ hits, now, follow, setFollow, onPick }: { hits: Hit[]; now: number; follow: boolean; setFollow: (f: boolean) => void; onPick: (p: Picked) => void }) {
  const t = useT();
  const { doc, content, chapter, segments, index, playing, ended, jumps } = useStore(player, (s) => s);
  const look = useSettings((s) => s);
  const box = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  /** When the finger or the wheel last moved the text, until it comes to rest. */
  const touched = useRef(0);

  const byBlock = useMemo(() => {
    const m: Segment[][] = content!.chapters[chapter].blocks.map(() => []);
    for (const s of segments) m[s.block].push(s);
    return m;
  }, [content, chapter, segments]);

  const again = useMemo(() => twice(content!.chapters[chapter].blocks), [content, chapter]);
  const ribbons = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const x of doc!.marks ?? []) if (x.chapter === chapter) m.set(x.block, [...(m.get(x.block) ?? []), x.from]);
    return m;
  }, [doc!.marks, chapter]);
  const written = useNotes(doc!);
  const pins = useMemo(() => {
    const m = new Map<number, AnyNote[]>();
    for (const n of written) if (n.place!.chapter === chapter) m.set(n.place!.last, [...(m.get(n.place!.last) ?? []), n]);
    return m;
  }, [written, chapter]);
  useEffect(() => {
    const root = sheet.current;
    if (!root) return;
    const here = written.filter((n) => n.place!.chapter === chapter);
    mark('aedo-note', here.filter(isMine).map((n) => stretchIn(root, n.place!)));
    mark('aedo-note-theirs', here.filter((n) => !isMine(n)).map((n) => stretchIn(root, n.place!)));
    return () => {
      mark('aedo-note', []);
      mark('aedo-note-theirs', []);
    };
  }, [written, chapter, segments]);

  // The text may change around what is selected, when a translation or the characters arrive.
  const shown = useRef(content!);
  useEffect(() => {
    if (shown.current === content) return;
    shown.current = content!;
    if (sheet.current) onPick(selected(sheet.current, chapter, content!));
  }, [content, chapter, onPick]);
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout>;
    const look = () => {
      clearTimeout(wait);
      // While the handles are being dragged it changes with every letter.
      wait = setTimeout(() => sheet.current && onPick(selected(sheet.current, chapter, shown.current)), 200);
    };
    document.addEventListener('selectionchange', look);
    return () => {
      clearTimeout(wait);
      document.removeEventListener('selectionchange', look);
      onPick(null);
    };
  }, [chapter, onPick]);

  const scrollTo = useCallback((el: Element | null | undefined, smooth: boolean, force: boolean) => {
    const b = box.current;
    if (!b || !el) return;
    const r = el.getBoundingClientRect();
    const v = b.getBoundingClientRect();
    if (!force && r.top > v.top + v.height * 0.12 && r.bottom < v.top + v.height * 0.72) return;
    const top = b.scrollTop + r.top - v.top - v.height * 0.28;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    b.scrollTo({ top, behavior: smooth && !calm && Math.abs(top - b.scrollTop) < v.height * 2 ? 'smooth' : 'auto' });
  }, []);
  const looking = useRef(0);
  /**
   * Paragraphs off screen are measured when they come near, and in a long chapter that moves everything by several
   * screens, even a while after arriving. It keeps looking until the sentence is there and nothing moves. `exact`, for
   * the long jumps, also puts it at its height; otherwise being in sight is enough.
   */
  const reach = useCallback((exact: boolean) => {
    const since = Date.now();
    const me = ++looking.current;
    let still = 0;
    let last = -1;
    const look = () => {
      const b = box.current;
      const el = sheet.current?.querySelector('.s.on');
      if (!b || !el || me !== looking.current || touched.current > since || still > 10 || Date.now() - since > 2500) return;
      const v = b.getBoundingClientRect();
      const y = (el.getBoundingClientRect().top - v.top) / v.height;
      const moving = last >= 0 && b.scrollTop !== last;
      last = b.scrollTop;
      const stuck = y > 0.28 ? b.scrollTop + b.clientHeight >= b.scrollHeight - 2 : b.scrollTop <= 0;
      const off = exact ? Math.abs(y - 0.28) > 0.02 : (y < 0 || y > 0.8) && (!moving || Math.abs(y) > 2.5);
      if (off && !stuck) {
        still = 0;
        scrollTo(el, false, true);
      } else if (!moving) still++;
      requestAnimationFrame(look);
    };
    look();
  }, [scrollTo]);

  // What the reader has in front, and how high, so that it stays there when the text changes shape.
  const held = useRef<{ el: Element; at: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hold = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const b = box.current;
      if (!b) return;
      const v = b.getBoundingClientRect();
      const at = (e: Element) => (e.getBoundingClientRect().top - v.top) / v.height;
      const on = b.querySelector('.s.on');
      const below = (l: Iterable<Element>) => [...l].find((e) => e.getBoundingClientRect().bottom > v.top + 8);
      if (touched.current && player.get().playing) setFollow(!!on && at(on) > 0 && at(on) < 0.8);
      touched.current = 0;
      const seen = on && at(on) > -0.05 && at(on) < 0.9 ? on : below(below(sheet.current!.children)?.querySelectorAll('.s') ?? []);
      held.current = seen ? { el: seen, at: at(seen) } : null;
    }, 150);
  }, [setFollow]);
  const restore = useCallback(() => {
    const put = () => {
      const [b, h] = [box.current, held.current];
      if (!b || !h?.el.isConnected || (b.scrollTop === 0 && h.at < 0.3)) return;
      const v = b.getBoundingClientRect();
      b.scrollTop += h.el.getBoundingClientRect().top - v.top - Math.min(0.6, h.at) * v.height;
    };
    put();
    requestAnimationFrame(put);
  }, []);
  useEffect(() => {
    let width = box.current!.clientWidth;
    const o = new ResizeObserver(() => {
      if (box.current?.clientWidth === width) return;
      width = box.current!.clientWidth;
      restore();
    });
    o.observe(box.current!);
    return () => {
      clearTimeout(timer.current);
      o.disconnect();
    };
  }, [restore]);
  useLayoutEffect(restore, [restore, look.font, look.fontSize, look.lineHeight, look.width, look.justify]);
  useEffect(hold, [hold, index, chapter]);

  // Marking the sentence straight on the DOM avoids redrawing a whole chapter each time.
  const lastChapter = useRef(-1);
  const lastJump = useRef(jumps);
  useLayoutEffect(() => {
    const root = sheet.current;
    if (!root) return;
    root.querySelectorAll('.s.on').forEach((e) => e.classList.remove('on'));
    const el = root.querySelector(`[data-s="${index}"]`);
    el?.classList.add('on');
    const fresh = lastChapter.current !== chapter;
    const jumped = lastJump.current !== jumps;
    lastChapter.current = chapter;
    lastJump.current = jumps;
    if (!el) return;
    const v = box.current!.getBoundingClientRect();
    const far = Math.abs(el.getBoundingClientRect().top - v.top) > v.height * 1.5;
    if (fresh && index === 0) {
      box.current!.scrollTop = 0;
    } else if (fresh || (jumped && far)) reach(true);
    else if (jumped || (follow && settings.get().autoScroll && !touched.current)) {
      scrollTo(el, true, false);
      if (jumped || player.get().playing) requestAnimationFrame(() => touched.current || reach(false));
    }
  }, [index, chapter, segments, follow, jumps, scrollTo, reach]);

  // Word by word, painted by the browser without touching the text.
  useWord(playing && look.highlightWords && canHighlight, (w) => {
    const node = sheet.current?.querySelector('.s.on')?.firstChild;
    if (!w || !node || (node as globalThis.Text).length < w.to) return mark('aedo-word', []);
    const r = document.createRange();
    r.setStart(node, w.from);
    r.setEnd(node, w.to);
    mark('aedo-word', [r]);
  }, [index, chapter]);

  useEffect(() => {
    const root = sheet.current;
    if (!root) return;
    const here = hits.filter((h) => h.chapter === chapter);
    mark('aedo-find', here.slice(0, 400).map((h) => rangeIn(root, h.block, h.from, h.to)));
    const cur = hits[now];
    const r = cur?.chapter === chapter ? rangeIn(root, cur.block, cur.from, cur.to) : null;
    mark('aedo-find-now', [r]);
    if (cur && r) {
      setFollow(false);
      const el = root.querySelector(`[data-b="${cur.block}"]`);
      scrollTo(el, false, true);
      requestAnimationFrame(() => r.startContainer.isConnected && scrollTo({ getBoundingClientRect: () => r.getBoundingClientRect() } as Element, false, true));
    }
    return () => {
      mark('aedo-find', []);
      mark('aedo-find-now', []);
    };
  }, [hits, now, chapter, segments, scrollTo, setFollow]);

  // With the finger on the text, the reading stops pulling from it. It goes on by itself if the sentence is still in sight.
  const userMoved = () => {
    touched.current = Date.now();
    hold();
  };

  const [asked, ask] = useState<{ chapter: number; seg: Segment } | null>(null);
  const people = content!.cast?.people;
  const names = useMemo(() => people && ((who: number) => nameOf({ people } as Cast, who, t)), [people, t]);
  const chapters = content!.chapters;
  const style = {
    '--rf': look.font === 'serif' ? 'var(--serif)' : look.font === 'sans' ? 'var(--ui)' : 'system-ui, sans-serif',
    '--rs': `${look.fontSize}px`,
    '--rl': look.lineHeight,
    '--measure': { narrow: 46, normal: 60, wide: 84 }[look.width],
  } as React.CSSProperties;

  return (
    <div className="text" ref={box} onScroll={hold} onWheel={userMoved} onTouchMove={userMoved} tabIndex={-1}>
      <div
        ref={sheet}
        className={['sheet', look.justify && 'just', hits.length > 0 && 'whole'].filter(Boolean).join(' ')}
        style={style}
        lang={doc!.lang}
        onClick={(e) => {
          const pin = (e.target as Element).closest<HTMLElement>('[data-note]');
          if (pin) return openNote(pin.dataset.note!);
          const who = (e.target as Element).closest<HTMLElement>('[data-who]');
          if (who) return ask({ chapter, seg: segments[Number(who.dataset.who)] });
          const s = (e.target as Element).closest<HTMLElement>('[data-s]') ?? nearest(e);
          // Selecting text to copy it must not move the voice.
          if (!s || String(getSelection() ?? '').trim()) return;
          goTo(chapter, Number(s.dataset.s), true);
        }}
      >
        {chapters[chapter].blocks.map((b, i) => <Para key={`${chapter}-${i}`} again={again.has(i)} n={i} block={b} segs={byBlock[i]} pins={pins.get(i)} marks={ribbons.get(i)} names={b.talk && names} />)}
        {chapter === chapters.length - 1 && ended && (
          <div className="ending"><Lyre size={48} /><b className="title">{t('theEnd')}</b>{t('endBody', { t: doc!.title })}</div>
        )}
        {chapters.length > 1 && (
          <nav className="chapnav" aria-label={t('contents')}>
            {chapter > 0 ? <button className="btn" onClick={() => goTo(chapter - 1, 0)}><Icon name="left" size={18} />{t('prevChapter')}</button> : <span />}
            {chapter < chapters.length - 1 && <button className="btn" onClick={() => goTo(chapter + 1, 0)}>{t('nextChapter')}<Icon name="right" size={18} /></button>}
          </nav>
        )}
      </div>
      {asked && <AskWho {...asked} onClose={() => ask(null)} />}
    </div>
  );
}

function Toc({ onPick, audio, marks }: { onPick: () => void; audio?: () => void; marks: () => void }) {
  const n = useStore(notes, (s) => notesOf(player.get().doc!.id, s.list).length);
  const t = useT();
  const { doc, content, chapter } = useStore(player, (s) => s);
  const rate = useSettings((s) => s.rate);
  const ref = useRef<HTMLElement>(null);
  const [here, setHere] = useState<number[]>([]);
  useEffect(() => {
    let old = false;
    void savedChapters(doc!).then((l) => !old && setHere(l));
    return () => void (old = true);
  }, [doc!.id, doc!.saved?.done, doc!.saved?.voice.id, !doc!.saved, shownIn(doc!)]);
  useEffect(() => {
    // Recent browsers return a promise here, and an effect must return nothing.
    void ref.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }, []);
  return (
    <nav className="toc" aria-label={t('contents')} ref={ref}>
      {audio && <button className="get" onClick={audio}><Icon name="download" size={18} /><span>{downloadLabel(doc!, t)}</span></button>}
      {n > 0 && <button className="get" onClick={() => showNotes(doc!.id)}><Icon name="note" size={18} /><span>{t('notesCount', { n })}</span></button>}
      {!!doc!.marks?.length && <button className="get" onClick={marks}><Icon name="mark" size={18} /><span>{t('marksCount', { n: doc!.marks.length })}</span></button>}
      {content!.chapters.map((c, i) => {
        const end = doc!.chapterOffsets[i + 1] ?? doc!.chars;
        return (
          <button key={i} aria-current={i === chapter} onClick={() => { goTo(i, 0); onPick(); }}>
            <span>{c.title || (i === 0 ? t('start') : t('chapter', { n: i + 1 }))}</span>
            {here[i] >= 1 && <span className="got"><Icon name="download" size={14} /><span className="sr">{t('savedHere')}</span></span>}
            <small>{duration((end - doc!.chapterOffsets[i]) / CPS / rate, t)}</small>
          </button>
        );
      })}
    </nav>
  );
}

/** On a phone held upright there is no room in the bar for everything. */
function useNarrow() {
  const m = useMemo(() => matchMedia('(max-width: 760px)'), []);
  const [on, set] = useState(m.matches);
  useEffect(() => {
    const look = () => set(m.matches);
    m.addEventListener('change', look);
    return () => m.removeEventListener('change', look);
  }, [m]);
  return on;
}

/** The sentence where the voice is or, in a footnote, the one that calls it: that is where a bookmark or a note goes. */
function atText({ content, chapter, segments, index }: Pick<PlayerState, 'content' | 'chapter' | 'segments' | 'index'>): Segment | undefined {
  const s = segments[index];
  if (s?.foot === undefined) return s;
  const own = segments.filter((x) => x.block === s.block && x.foot === undefined);
  const at = content?.chapters[chapter]?.blocks[s.block]?.foot?.[s.foot]?.at ?? 0;
  return own.find((x) => x.to >= at) ?? own[own.length - 1] ?? s;
}

/** Puts a bookmark on this page, or takes away the one it has. */
function toggleMark(t: typeof tr, all: () => void) {
  const { doc, content, chapter } = player.get();
  const s = atText(player.get());
  if (!doc || !content || !s) return;
  const here = { chapter, block: s.block, from: s.from };
  const old = markHere(doc, content, here);
  const n = pageAt(doc, content, chapter, s);
  if (old) {
    void dropMark(doc.id, old.id);
    toast(t('markGone'), 'info', { label: t('undo'), run: () => void restoreMark(doc.id, old) }, 'mark');
  } else {
    void addMark(doc.id, here);
    toast(n ? t('markPutPage', { n }) : t('markPut'), 'info', { label: t('markAll'), run: all }, 'mark');
  }
}

function MarkButton({ all }: { all: () => void }) {
  const t = useT();
  const on = useStore(player, (s) => {
    const here = atText(s);
    return !!here && !!markHere(s.doc!, s.content!, { chapter: s.chapter, ...here });
  });
  return <IconButton icon={on ? 'markOn' : 'mark'} label={t('bookmark')} aria-pressed={on} className="mk" onClick={() => toggleMark(t, all)} />;
}

function Marks({ onClose }: { onClose: () => void }) {
  const t = useT();
  const s = useStore(player, (x) => x);
  const [d, c] = [s.doc!, s.content!];
  const list = marksOf(d);
  const line = (p: Place) => {
    const n = pageAt(d, c, p.chapter, p);
    return [n && t('pageN', { n }), c.chapters.length > 1 && c.chapters[p.chapter]?.title].filter(Boolean).join(' · ').replace(/^./, (x) => x.toUpperCase());
  };
  const to = (p: Place) => () => { onClose(); goPlace(p); };
  const lost = !s.ended && d.last && away(s, d.last) ? d.last : undefined;
  return (
    <Sheet wide calm title={t('bookmarks')} onClose={onClose}>
      {lost && <button className="choice" onClick={to(lost)}><Icon name="restart" /><span><b>{t('markBack')}</b><small>{line(lost)}</small></span></button>}
      {list.length ? (
        <ul className="marks-list">
          {list.map((m) => (
            <li key={m.id} className="row">
              <button className="grow" onClick={to(m)}><Icon name="markOn" size={20} /><span><q>{quoteAt(d, c, m)}</q><small>{line(m)}</small></span></button>
              <IconButton icon="trash" size={19} label={t('markDrop')} onClick={() => { void dropMark(d.id, m.id); toast(t('markGone'), 'info', { label: t('undo'), run: () => void restoreMark(d.id, m) }, 'mark'); }} />
            </li>
          ))}
        </ul>
      ) : <p>{t('marksNone')}</p>}
      <p className="hint">{t('marksHint')}</p>
    </Sheet>
  );
}

/** After looking at another part of the book, the way back to where the voice was. */
function WayBack() {
  const t = useT();
  const s = useStore(player, (x) => x);
  const m = s.doc!.last!;
  const n = pageAt(s.doc!, s.content!, m.chapter, m);
  return (
    <div className="wayback">
      <button onClick={() => goPlace(m)}><Icon name="restart" size={18} />{n ? t('markBackPage', { n }) : t('markBack')}</button>
      <IconButton icon="close" size={17} label={t('markStay')} onClick={stayHere} />
    </div>
  );
}

const LANGS = ['es', 'en', 'fr', 'pt', 'it', 'de', 'ja', 'zh'];

/** A book that was added from the device and has not been read yet, or could not be. */
function Unread({ d }: { d: DocMeta }) {
  const t = useT();
  const now = useStore(reading, (s) => s);
  const mine = now.id === d.id;
  const why = d.waiting!.why;
  useEffect(() => {
    // Opening it asks for it: it goes before the others, and the server recognises its pages if they are pictures.
    if (!why || (why === 'scanned' && mayScan())) void read(d.id);
  }, [d.id]);
  const text = why === 'server' ? t('scanFailed', { n: d.title, d: '' }) : why ? t(`err_${why}` as Key, { n: d.title }) : mine && now.stage === 'reader' ? t('installingReader') : mine && now.stage === 'scan' ? t('scanning', { n: d.title }) : t('importing', { n: d.title });
  return (
    <div className="page unread">
      <IconButton icon="back" label={t('back')} onClick={() => go('/')} />
      <div className="empty">
        <Cover doc={d} />
        <h1 className="title">{d.title}</h1>
        <p role="status">{text}</p>
        {!why && <div className="meter"><i style={{ width: `${mine ? Math.max(3, now.progress * 100) : 0}%` }} /></div>}
        {why && (
          <div className="acts">
            {why === 'scanned' && !mayScan() ? <button className="btn main" onClick={() => go('/connect')}>{t('connect')}</button> : <button className="btn main" onClick={() => void read(d.id)}>{t('retry')}</button>}
            <button className="btn" onClick={() => { go('/'); void deleteWithUndo(d); }}>{t('del')}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** While the paragraph where the reading is has not arrived, or when it cannot. The rest of the time it says nothing. */
function Turning({ d, open }: { d: DocMeta; open: () => void }) {
  const now = useTurning(d);
  const raw = useStore(player, (s) => !!s.content?.chapters[s.chapter]?.blocks[s.segments[s.index]?.block]?.raw);
  if (!now || !raw) return null;
  return <button className={now.bad ? 'turning bad' : 'turning'} onClick={open} role="status">{!now.bad && <span className="spin" />}{now.text}</button>;
}

/** The sentence that is shaded. */
function sentence(): { place: Stretch; quote: string } | null {
  const { chapter } = player.get();
  const s = atText(player.get());
  return s ? { place: { chapter, block: s.block, from: s.from, last: s.block, to: s.to }, quote: s.text } : null;
}

export function Reader({ id }: { id: string }) {
  const t = useT();
  const { doc, content } = useStore(player, (s) => s);
  const hasServer = useSettings((s) => s.servers.length > 0);
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>('loading');
  const [toc, setToc] = useState(false);
  const [look, setLook] = useState(false);
  const [original, setOriginal] = useState(false);
  const [card, setCard] = useState(false);
  const [audio, setAudio] = useState(false);
  const [marks, setMarks] = useState(false);
  const [tongue, setTongue] = useState(false);
  const [feet, setFeet] = useState(false);
  const turns = useTurns(doc);
  const [query, setQuery] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [follow, setFollow] = useState(true);
  const loaded = useStore(library, (s) => s.loaded);
  const entry = useStore(library, (s) => s.docs.find((d) => d.id === id));
  const unread = !!entry?.waiting;
  const cover = useCover(id);
  const input = useRef<HTMLInputElement>(null);
  const narrow = useNarrow();
  // And how many notes it has.
  useStore(notes, (s) => s.list);
  const [picked, setPicked] = useState<Picked>(null);
  const lost = useStore(player, (s) => s.doc?.id === id && !s.ended && away(s, s.doc.last));
  const books = useStore(shelf, (s) => s.books);

  useEffect(() => {
    if (!loaded || unread) return;
    setState('loading');
    setOriginal(false);
    setQuery(null);
    setFollow(true);
    void openDoc(id).then((ok) => setState(ok ? 'ok' : 'missing'));
  }, [id, loaded, unread]);
  // Its menu says whether it is on the server, and there may be notes from the others.
  const changes = useStore(status, (s) => s.info?.changes);
  useEffect(() => {
    if (state === 'ok') void syncNotes(id);
  }, [id, state, books, changes]);
  useEffect(() => {
    if (cover) setArtwork(id, cover);
  }, [cover, id]);

  // Wherever the voice is sent, and when it starts, the text goes with it: what is being read is always in sight.
  const jumps = useStore(player, (s) => s.jumps);
  const playing = useStore(player, (s) => s.playing);
  useEffect(() => setFollow(true), [jumps]);
  useEffect(() => {
    if (playing) setFollow(true);
  }, [playing]);

  const hits = useMemo(() => (query && content ? findAll(content, query) : []), [query, content]);
  const jump = (n: number) => {
    if (!hits.length) return;
    const i = (n + hits.length) % hits.length;
    setNow(i);
    const h = hits[i];
    if (h.chapter !== player.get().chapter) goTo(h.chapter, 0, false, true);
  };
  useEffect(() => {
    if (!hits.length) return setNow(0);
    const c = player.get().chapter;
    const i = hits.findIndex((h) => h.chapter >= c);
    setNow(Math.max(0, i));
    if (i < 0 || hits[i].chapter !== c) goTo(hits[Math.max(0, i)].chapter, 0, false, true);
  }, [hits]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setQuery((q) => q ?? '');
        requestAnimationFrame(() => input.current?.select());
        return;
      }
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const act: Record<string, () => void> = {
        ' ': toggle,
        k: toggle,
        ArrowRight: () => (e.shiftKey ? stepBlock(1) : void step(1)),
        ArrowLeft: () => (e.shiftKey ? stepBlock(-1) : void step(-1)),
        '+': () => bumpRate(0.1),
        '-': () => bumpRate(-0.1),
        '/': () => { setQuery((q) => q ?? ''); requestAnimationFrame(() => input.current?.focus()); },
        o: () => player.get().doc?.hasOriginal && setOriginal((v) => !v),
        m: () => toggleMark(tr, () => setMarks(true)),
        n: () => { const h = sentence(); if (h) writeNote(id, h.place, h.quote); },
        Escape: () => setQuery(null),
      };
      // The space bar already presses a focused button.
      if (e.key === ' ' && el.closest('button, a, [role="menu"]')) return;
      const f = act[e.key];
      if (!f) return;
      e.preventDefault();
      f();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  if (entry?.waiting) return <div className="scroll"><Unread d={entry} /></div>;
  if (state === 'missing') return <div className="page empty"><h1 className="title">{t('notFound')}</h1><a className="btn main" href="#/" style={{ textDecoration: 'none' }}>{t('library')}</a></div>;
  if (state === 'loading' || !doc || !content || doc.id !== id) return <div className="reader" />;

  const many = content.chapters.length > 1;
  const find = () => {
    setQuery(query === null ? '' : null);
    requestAnimationFrame(() => input.current?.focus());
  };
  return (
    <div className="reader">
      <header className="bar">
        <IconButton icon="back" label={t('back')} onClick={() => go('/')} />
        {many && <IconButton icon="toc" label={t('contents')} aria-pressed={toc} onClick={() => setToc(!toc)} />}
        <h1>{doc.title}<small>{doc.author}</small></h1>
        {!narrow && <IconButton icon="search" label={t('findInDoc')} aria-pressed={query !== null} onClick={find} />}
        {doc.hasOriginal && <IconButton icon={original ? 'text' : 'page'} label={t(original ? 'textView' : 'original')} aria-pressed={original} onClick={() => { setOriginal(!original); setFollow(true); }} />}
        {turns && <IconButton icon="translate" label={t(isTurned(doc) ? 'showOriginal' : doc.tongue ? 'showTranslation' : 'translate')} aria-pressed={isTurned(doc)} onClick={() => (doc.tongue ? void turnTo(doc.id, isTurned(doc) ? null : doc.tongue.to) : setTongue(true))} />}
        <MarkButton all={() => setMarks(true)} />
        <IconButton icon="type" label={t('appearance')} onClick={() => setLook(true)} />
        <MenuButton
          label={t('more')}
          items={[...(narrow ? [{ label: t('findInDoc'), icon: 'search', run: find }] : []), { label: doc.marks?.length ? t('marksCount', { n: doc.marks.length }) : t('bookmarks'), icon: 'mark', run: () => setMarks(true) }, ...(doc.tongue ? [{ label: t('turnMenu'), icon: 'translate', run: () => setTongue(true) }] : []), ...(mayFeet(entry ?? doc, content) ? [{ label: t('footnotes'), icon: 'text', run: () => setFeet(true) }] : []), ...docMenu(entry ?? doc, t, () => setCard(true), () => setAudio(true), hasServer)].map((i) => (i.danger ? { ...i, run: () => { go('/'); i.run(); } } : i))}
        >
          <Icon name="more" />
        </MenuButton>
      </header>
      {query !== null && (
        <form className="findbar" role="search" onSubmit={(e) => { e.preventDefault(); jump(now + 1); }}>
          <input ref={input} className="field" type="search" placeholder={t('findInDoc')} aria-label={t('findInDoc')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery(null)} />
          <output>{hits.length ? `${now + 1} / ${hits.length}` : query.trim().length > 1 ? t('matches', { n: 0 }) : ''}</output>
          <IconButton icon="up" label={t('prevMatch')} disabled={!hits.length} onClick={() => jump(now - 1)} />
          <IconButton icon="down" label={t('nextMatch')} disabled={!hits.length} onClick={() => jump(now + 1)} />
          <IconButton icon="close" label={t('close')} onClick={() => setQuery(null)} />
        </form>
      )}
      {isTurned(doc) && <Turning d={doc} open={() => setTongue(true)} />}
      <div className="stage">
        {toc && many && <Toc marks={() => setMarks(true)} audio={hasServer || doc.saved ? () => setAudio(true) : undefined} onPick={() => innerWidth <= 760 && setToc(false)} />}
        {original ? <Pages follow={follow} setFollow={setFollow} /> : <Text hits={hits} now={now} follow={follow} setFollow={setFollow} onPick={setPicked} />}
        {!follow && query === null && (
          <button className="tovoice" onClick={() => setFollow(true)}><Lyre size={19} />{t('backToVoice')}</button>
        )}
        {follow && lost && <WayBack />}
        <Jot sel={picked} place={sentence} />
      </div>
      <PlayerBar />
      {look && (
        <Appearance onClose={() => setLook(false)}>
          {!isTurned(doc) && <label className="setrow">
            {t('lang')}
            <select className="field" style={{ width: 'auto' }} value={doc.lang} onChange={(e) => void patchDoc(doc.id, { lang: e.target.value })}>
              {[...new Set([doc.lang, ...LANGS])].map((l) => <option key={l} value={l}>{langName(l)}</option>)}
            </select>
          </label>}
        </Appearance>
      )}
      {card && <Details id={doc.id} onClose={() => setCard(false)} />}
      {tongue && <Turn d={doc} own={entry?.lang ?? doc.lang} onClose={() => setTongue(false)} />}
      {feet && <Feet d={entry ?? doc} has={!!content.feet} onClose={() => setFeet(false)} />}
      {marks && <Marks onClose={() => setMarks(false)} />}
      {audio && <Download id={doc.id} onClose={() => setAudio(false)} />}
    </div>
  );
}
