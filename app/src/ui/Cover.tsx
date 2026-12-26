import { memo, useEffect, useRef, useState } from 'react';
import { hash } from '../lib/clips';
import { coverStored, getCover } from '../lib/db';
import { getBookPart } from '../lib/server';
import { shelfServer } from '../lib/shared';
import { useStore } from '../lib/store';
import type { DocMeta, SharedBook } from '../lib/types';

/** Ground and strings, after the colours Homer gives to things. */
const PALETTE: [string, string, string][] = [
  ['#6d1436', '#f0a3b8', '#ffffff'], // wine-dark sea
  ['#143a5a', '#8fc4e8', '#ffffff'], // Aegean
  ['#ffc94d', '#7a4a00', '#2b1a00'], // saffron dawn
  ['#3f4a22', '#c5d38a', '#ffffff'], // olive
  ['#d9dfe4', '#5b6b78', '#1c2730'], // bronze-grey
  ['#2b2140', '#b5a2e8', '#ffffff'], // night
];

function wrap(title: string, max = 14): string[] {
  const lines: string[] = [];
  for (const w of title.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + ' ' + w).length <= max) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w.length > max + 3 ? w.slice(0, max + 1) + '…' : w);
  }
  if (lines.length > 5) {
    lines.length = 5;
    lines[4] = lines[4].slice(0, max - 1) + '…';
  }
  return lines;
}

/** Every document without a cover gets its own chord: strings drawn from its title. */
export function Generated({ title, author }: { title: string; author?: string }) {
  const h = hash(title + (author ?? ''));
  let seed = parseInt(h.slice(0, 7), 36);
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const [bg, line, ink] = PALETTE[Math.floor(rnd() * PALETTE.length)];
  const strings = Array.from({ length: 13 }, (_, i) => {
    const env = Math.sin(((i + 0.5) / 13) * Math.PI);
    return 14 + env * (30 + rnd() * 62);
  });
  return (
    <svg viewBox="0 0 150 200" aria-hidden="true">
      <rect width="150" height="200" fill={bg} />
      {strings.map((l, i) => (
        <path key={i} d={`M${15 + i * 10} ${140 - l / 2}v${l}`} stroke={line} strokeWidth="4" strokeLinecap="round" />
      ))}
      <text fill={ink} fontFamily="Commissioner Variable, sans-serif" fontSize="16" fontWeight="640" style={{ fontVariationSettings: "'FLAR' 100" }}>
        {wrap(title).slice(0, 4).map((l, i) => (
          <tspan key={i} x="13" y={27 + i * 18}>
            {l}
          </tspan>
        ))}
      </text>
    </svg>
  );
}

const urls = new Map<string, string | null>();
// The catalogue may bring one later.
coverStored.subscribe(() => urls.delete(coverStored.get().id));

export function useCover(id: string | undefined): string | null | undefined {
  const [, tick] = useState(0);
  const late = useStore(coverStored, (s) => s.id === id);
  useEffect(() => {
    if (!id || urls.has(id)) return;
    let live = true;
    void getCover(id)
      .catch(() => undefined)
      .then((c) => {
        if (!urls.has(id)) urls.set(id, c ? URL.createObjectURL(new Blob([c.data], { type: c.mime })) : null);
        if (live) tick((n) => n + 1);
      });
    return () => void (live = false);
  }, [id, late]);
  return id ? urls.get(id) : null;
}

/** The covers of the books of the server, which are asked for when they come into view. */
const theirs = new Map<string, Promise<string | null>>();
function useTheirCover(b: SharedBook | undefined, near: boolean): string | null | undefined {
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    const s = shelfServer();
    if (!b || !near || !s) return;
    if (!b.cover) return setUrl(null);
    const key = `${s.id}:${b.id}`;
    let job = theirs.get(key);
    if (!job) {
      theirs.set(key, (job = getBookPart(s, b.id, 'cover').then((x) => URL.createObjectURL(x))));
      job.catch(() => theirs.delete(key));
    }
    let live = true;
    job.then((u) => live && setUrl(u), () => live && setUrl(null));
    return () => void (live = false);
  }, [b?.id, b?.cover, near]);
  return url;
}

export function TheirCover({ book, mine }: { book: SharedBook; mine?: DocMeta }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { rootMargin: '500px' });
    o.observe(ref.current!);
    return () => o.disconnect();
  }, []);
  const url = useTheirCover(book, near);
  const p = mine ? (mine.finishedAt ? 1 : mine.progress) : 0;
  return (
    <div className="cover" ref={ref}>
      {url ? <img src={url} alt="" /> : url === null && <Generated title={book.title} author={book.author} />}
      {p > 0.003 && <div className="prog"><i style={{ width: `${p * 100}%` }} /></div>}
    </div>
  );
}

export const Cover = memo(function Cover({ doc, progress }: { doc: DocMeta; progress?: boolean }) {
  const url = useCover(doc.id);
  const p = doc.finishedAt ? 1 : doc.progress;
  return (
    <div className="cover">
      {url ? <img src={url} alt="" /> : url === null && <Generated title={doc.title} author={doc.author} />}
      {progress && p > 0.003 && (
        <div className="prog">
          <i style={{ width: `${p * 100}%` }} />
        </div>
      )}
    </div>
  );
});
