import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../lib/i18n';
import { goTo, player } from '../lib/player';
import { rectsFor } from '../lib/parse/layout';
import { openPdf } from '../lib/parse/pdf';
import { footStart, printed, segmentAt, segmentBlocks } from '../lib/segment';
import { useSettings } from '../lib/settings';
import { originalOf } from '../lib/shared';
import { ServerError } from '../lib/server';
import { useStore } from '../lib/store';
import type { Block, DocContent, Stretch } from '../lib/types';
import { Icon } from './icons';
import { openNote } from './Notes';
import { isMine, useNotes, type AnyNote } from './Reader';
import { useWord } from './word';

type Rect = ReturnType<typeof rectsFor>[number];
/** A note on a page. Several may end in the same place, and then their pins go one after another. */
type Written = { n: AnyNote; rects: Rect[]; pin?: Rect; nth: number };
type Pdf = Awaited<ReturnType<typeof openPdf>>;

const free = (c: HTMLCanvasElement) => {
  c.remove();
  c.width = 0; // iOS only frees the memory this way
};

/** The lines that a stretch of the text takes up on paper. */
function rectsOf(c: DocContent, p: Stretch): Rect[] {
  const out: Rect[] = [];
  for (let b = p.block; b <= p.last; b++) out.push(...rectsFor(c.chapters[p.chapter]?.blocks[b]?.lines, b === p.block ? p.from : 0, b === p.last ? p.to : Infinity));
  return out;
}

const pc = (v: number, of: number) => `${(v / of) * 100}%`;
const spot = (r: Rect, size: [number, number]) => ({ left: pc(r.x - 1, size[0]), top: pc(r.y - r.h * 0.08, size[1]), width: pc(r.w + 2, size[0]), height: pc(r.h * 1.3, size[1]) });

function Page({ pdf, n, width, size, rects, written, marks, onPoint }: { pdf: Pdf; n: number; width: number; size: [number, number]; rects: Rect[]; written?: Written[]; marks?: Rect[]; onPoint: (x: number, y: number) => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '900px' });
    o.observe(ref.current!);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current!;
    if (near) return () => el.querySelectorAll('canvas').forEach(free);
  }, [near, pdf]);
  // Drawn again when the page gets another width. The old drawing stays until the new one is ready.
  useEffect(() => {
    if (!near) return;
    const el = ref.current!;
    const canvas = document.createElement('canvas');
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
    let live = true;
    void (async () => {
      const page = await pdf.getPage(n);
      if (!live) return;
      const viewport = page.getViewport({ scale: (el.clientWidth / size[0]) * Math.min(devicePixelRatio || 1, 2.5) });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      task = page.render({ canvas, viewport });
      await task.promise.catch(() => {});
      if (!live) return;
      el.querySelectorAll('canvas').forEach(free);
      el.prepend(canvas);
    })();
    return () => {
      live = false;
      task?.cancel();
      if (!canvas.isConnected) free(canvas);
    };
  }, [near, n, pdf, width]);
  return (
    <div
      ref={ref}
      className="pg"
      data-page={n}
      style={{ aspectRatio: `${size[0]} / ${size[1]}` }}
      onClick={(e) => {
        const r = ref.current!.getBoundingClientRect();
        onPoint(((e.clientX - r.left) / r.width) * size[0], ((e.clientY - r.top) / r.height) * size[1]);
      }}
    >
      {written?.flatMap((w) => w.rects.map((r, i) => <i key={`${w.n.id}${i}`} className={isMine(w.n) ? 'nt' : 'nt theirs'} style={spot(r, size)} />))}
      {rects.map((r, i) => <i key={i} className="on" style={spot(r, size)} />)}
      {written?.map((w) => w.pin && (
        <button
          key={w.n.id}
          type="button"
          className={isMine(w.n) ? 'pin' : 'pin theirs'}
          aria-label={t('noteOpen', { t: w.n.text.slice(0, 80) })}
          style={{ left: `min(calc(${pc(w.pin.x + w.pin.w, size[0])} + ${w.nth * 25 + 3}px), calc(100% - 22px))`, top: pc(w.pin.y, size[1]) }}
          onClick={(e) => { e.stopPropagation(); openNote(w.n.id); }}
        ><Icon name="note" size={15} strokeWidth={2.4} /></button>
      ))}
      {marks?.map((m, i) => <b key={i} className="ribbon" style={{ top: pc(m.y, size[1]) }} />)}
    </div>
  );
}

/** The PDF as it was printed, with the sentence being read marked on the page. */
/** Where a sentence is on the pages, also one of a footnote. */
const stretch = (b: Block | undefined, s: Parameters<typeof printed>[1]) => {
  const { lines, from, to } = printed(b, s);
  return rectsFor(lines, from, to);
};

export function Pages({ follow, setFollow }: { follow: boolean; setFollow: (f: boolean) => void }) {
  const { doc, content, chapter, segments, index, playing } = useStore(player, (s) => s);
  const words = useSettings((s) => s.highlightWords);
  const written = useNotes(doc!);
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [sizes, setSizes] = useState<[number, number][]>([]);
  const box = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const o = new ResizeObserver(([e]) => {
      clearTimeout(timer);
      timer = setTimeout(() => setWidth(Math.round(e.contentRect.width)), 150);
    });
    o.observe(box.current!);
    return () => {
      clearTimeout(timer);
      o.disconnect();
    };
  }, []);
  // Turning the phone moves every page: the sentence goes back to its place.
  const seen = useRef(0);
  const touched = useRef(false);
  const still = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(still.current), []);

  useEffect(() => {
    let live = true;
    let p: Pdf | undefined;
    const ctl = new AbortController();
    setFailed(false);
    void (async () => {
      const f = await originalOf(doc!, ctl.signal);
      if (!live) return;
      p = await openPdf(f);
      const out: [number, number][] = [];
      for (let i = 1; i <= p.numPages; i++) {
        const v = (await p.getPage(i)).getViewport({ scale: 1 });
        out.push([v.width, v.height]);
      }
      if (!live) return void p.loadingTask.destroy();
      setSizes(out);
      setPdf(p);
    })().catch((e) => {
      if (!live) return;
      if (!(e instanceof ServerError)) console.error(e);
      setFailed(true);
    });
    return () => {
      live = false;
      ctl.abort();
      void p?.loadingTask.destroy();
    };
  }, [doc!.id]);

  const rects = useMemo(() => {
    const s = segments[index];
    return s ? stretch(content!.chapters[chapter].blocks[s.block], s) : [];
  }, [content, chapter, segments, index]);

  const byPage = useMemo(() => {
    const m = new Map<number, Written[]>();
    const ends = new Map<string, number>();
    for (const n of written) {
      const all = rectsOf(content!, n.place!);
      const end = `${n.place!.chapter}:${n.place!.last}:${n.place!.to}`;
      const nth = ends.get(end) ?? 0;
      ends.set(end, nth + 1);
      for (const page of new Set(all.map((r) => r.page))) m.set(page, [...(m.get(page) ?? []), { n, rects: all.filter((r) => r.page === page), pin: all[all.length - 1].page === page ? all[all.length - 1] : undefined, nth }]);
    }
    return m;
  }, [written, content]);
  const marks = useMemo(() => {
    const all = new Map<number, Rect[]>();
    for (const m of doc!.marks ?? []) {
      const r = rectsFor(content!.chapters[m.chapter]?.blocks[m.block]?.lines, m.from, m.from + 1)[0];
      if (r) all.set(r.page, [...(all.get(r.page) ?? []), r]);
    }
    return all;
  }, [doc!.marks, content]);

  // The word, over the sentence. Straight on the page, or every word would redraw all of them.
  const word = useRef<HTMLElement[]>([]);
  useWord(playing && words && !!pdf, (w) => {
    for (const e of word.current) e.remove();
    word.current = [];
    const s = segments[index];
    if (!w || !s) return;
    for (const r of stretch(content!.chapters[chapter].blocks[s.block], { ...s, from: s.from + w.from, to: s.from + w.to })) {
      const e = document.createElement('i');
      e.className = 'w';
      Object.assign(e.style, spot(r, sizes[r.page - 1]));
      box.current?.querySelector(`[data-page="${r.page}"]`)?.append(e);
      word.current.push(e);
    }
  }, [index, chapter, pdf, segments]);

  useEffect(() => {
    if (seen.current !== width) first.current ||= follow;
    seen.current = width;
    if (!pdf || !rects.length || touched.current || (!follow && !first.current)) return;
    const b = box.current!;
    const pg = b.querySelector<HTMLElement>(`[data-page="${rects[0].page}"]`);
    if (!pg) return;
    const y = pg.offsetTop + (rects[0].y / sizes[rects[0].page - 1][1]) * pg.offsetHeight;
    if (!first.current && y > b.scrollTop + b.clientHeight * 0.1 && y < b.scrollTop + b.clientHeight * 0.75) return;
    b.scrollTo({ top: y - b.clientHeight * 0.28, behavior: first.current ? 'auto' : 'smooth' });
    first.current = false;
  }, [pdf, rects, follow, width]);

  const point = (page: number, x: number, y: number) => {
    let best: { c: number; b: number; at: number; d: number } | null = null;
    content!.chapters.forEach((ch, c) =>
      ch.blocks.forEach((bl, b) => {
        // Its notes are at the foot of the page, and their places come after those of the paragraph.
        for (const l of [...(bl.lines ?? []), ...(bl.foot ?? []).flatMap((f, k) => (f.lines ?? []).map((x) => ({ ...x, from: x.from + footStart(bl, k), to: x.to + footStart(bl, k) })))]) {
          if (l.page !== page) continue;
          const dx = Math.max(l.x - x, 0, x - l.x - l.w);
          const dy = Math.max(l.y - y, 0, y - l.y - l.h);
          const d = dx * dx + dy * dy * 2;
          if (!best || d < best.d) best = { c, b, d, at: l.from + Math.round(((Math.min(Math.max(x, l.x), l.x + l.w) - l.x) / Math.max(1, l.w)) * (l.to - l.from)) };
        }
      }),
    );
    if (!best || (best as { d: number }).d > 900) return;
    const { c, b, at } = best as { c: number; b: number; at: number };
    const segs = c === chapter ? segments : segmentBlocks(content!.chapters[c].blocks, doc!.lang);
    const i = segmentAt(segs, { block: b, from: at });
    setFollow(true);
    if (segs[i]?.block === b) goTo(c, i, true);
  };

  // With the finger on the page the reading stops pulling from it, and it goes on by itself if the sentence is still in sight.
  const rest = () => {
    clearTimeout(still.current);
    still.current = setTimeout(() => {
      if (!touched.current) return;
      touched.current = false;
      const [v, on] = [box.current?.getBoundingClientRect(), box.current?.querySelector('.pg .on')?.getBoundingClientRect()];
      if (v && player.get().playing) setFollow(!!on && on.top > v.top && on.top < v.top + v.height * 0.8);
    }, 150);
  };
  const moved = () => {
    touched.current = true;
    rest();
  };
  return (
    <div className="pages" ref={box} onScroll={rest} onWheel={moved} onTouchMove={moved}>
      {!pdf && (failed ? <p className="hint wait" role="alert">{t('noOriginal')}</p> : <span className="spin wait" />)}
      {pdf && sizes.map((s, i) => <Page key={i} pdf={pdf} n={i + 1} width={width} size={s} rects={rects.filter((r) => r.page === i + 1)} written={byPage.get(i + 1)} marks={marks.get(i + 1)} onPoint={(x, y) => point(i + 1, x, y)} />)}
    </div>
  );
}
