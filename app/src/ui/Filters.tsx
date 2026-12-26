import { useMemo, useState, type ReactNode } from 'react';
import { GENRES } from '../lib/books';
import { active, arrange, NONE, options, setFilter, view, type Filter, type Option } from '../lib/filters';
import { genreName, langName, useT, type Key } from '../lib/i18n';
import { library } from '../lib/library';
import { useStore } from '../lib/store';
import { Icon } from './icons';
import { Sheet } from './kit';

export const decade = (from: number, t: ReturnType<typeof useT>) => t('decade', { y: from });
export const FORM: Record<string, Key> = { book: 'books', paper: 'papers', article: 'articles', document: 'documents' };

/** What each part of a filter is called, and the filter without it. */
export function parts(f: Filter, t: ReturnType<typeof useT>): { label: string; off: Partial<Filter> }[] {
  const list = (k: 'status' | 'forms' | 'genres' | 'authors' | 'publishers' | 'tags' | 'langs', name: (v: string) => string) =>
    (f[k] as string[]).map((v) => ({ label: name(v), off: { [k]: (f[k] as string[]).filter((x) => x !== v) } as Partial<Filter> }));
  return [
    ...(f.favorite ? [{ label: t('favorites'), off: { favorite: false } }] : []),
    ...(f.saved ? [{ label: t('saved'), off: { saved: false } }] : []),
    ...list('forms', (v) => t(FORM[v])),
    ...list('status', (v) => t(v as Key)),
    ...list('genres', genreName),
    ...list('authors', (v) => v),
    ...(f.years ? [{ label: yearsLabel(f.years, t), off: { years: null } }] : []),
    ...list('tags', (v) => `#${v}`),
    ...list('publishers', (v) => v),
    ...list('langs', langName),
  ];
}

export function yearsLabel([a, b]: [number, number], t: ReturnType<typeof useT>): string {
  if (a === b) return String(a);
  if (a % 10 === 0 && b === a + 9) return decade(a, t);
  if (a <= 0) return t('until', { y: b });
  if (b >= 9999) return t('since', { y: a });
  return `${a}–${b}`;
}

export function Chip({ on, n, children, onClick, x }: { on?: boolean; n?: number; children: ReactNode; onClick: () => void; x?: boolean }) {
  return (
    <button type="button" className="chip" aria-pressed={on} onClick={onClick}>
      {children}
      {n !== undefined && <small>{n}</small>}
      {x && <Icon name="close" size={14} />}
    </button>
  );
}

function Facet({ title, list, chosen, name, pick, search }: { title: string; list: Option[]; chosen: string[]; name: (v: string) => string; pick: (v: string[]) => void; search?: string }) {
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const hit = q ? list.filter((o) => name(o.value).toLowerCase().includes(q.toLowerCase())) : list;
  const few = all || q ? hit : hit.filter((o, i) => i < 10 || chosen.includes(o.value));
  return (
    <section className="facet">
      <h3>{title}</h3>
      {search && list.length > 12 && <input className="field" type="search" placeholder={search} aria-label={search} value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="chips">
        {few.map((o) => (
          <Chip key={o.value} on={chosen.includes(o.value)} n={o.n || undefined} onClick={() => pick(chosen.includes(o.value) ? chosen.filter((c) => c !== o.value) : [...chosen, o.value])}>{name(o.value)}</Chip>
        ))}
        {few.length < hit.length && <button type="button" className="chip more" onClick={() => setAll(true)}>+{hit.length - few.length}</button>}
      </div>
    </section>
  );
}

export function FilterSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const docs = useStore(library, (s) => s.docs);
  const f = useStore(view, (s) => s.filter);
  const o = useMemo(() => options(docs), [docs]);
  const found = useMemo(() => arrange(docs, f, 'recent').length, [docs, f]);
  // Kinds of book you have none of are there too: choosing one brings suggestions.
  const genres = [...o.genres, ...GENRES.filter((g) => !o.genres.some((x) => x.value === g)).map((value) => ({ value, n: 0 }))];
  const now = Math.floor(new Date().getFullYear() / 10) * 10;
  const decades = [...new Set([...o.decades.map((d) => Number(d.value)), ...Array.from({ length: 9 }, (_, i) => now - i * 10)])].sort((a, b) => b - a);
  const [from, to] = f.years ?? [0, 9999];
  const year = (which: 0 | 1, text: string) => {
    const y = text.length === 4 ? Number(text) : 0;
    const next: [number, number] = which ? [from, y || 9999] : [y, to];
    setFilter({ years: next[0] === 0 && next[1] === 9999 ? null : next });
  };
  return (
    <Sheet wide calm title={t('filters')} onClose={onClose}>
      <Facet title={t('kind')} list={o.forms} chosen={f.forms} name={(v) => t(FORM[v])} pick={(v) => setFilter({ forms: v as Filter['forms'] })} />
      <Facet title={t('genre')} list={genres} chosen={f.genres} name={genreName} pick={(genres) => setFilter({ genres })} />
      <Facet title={t('author')} list={o.authors} chosen={f.authors} name={(v) => v} pick={(authors) => setFilter({ authors })} search={t('findAuthor')} />
      <section className="facet">
        <h3>{t('year')}</h3>
        <div className="chips">
          {decades.map((d) => {
            const on = from === d && to === d + 9;
            return <Chip key={d} on={on} n={o.decades.find((x) => x.value === String(d))?.n} onClick={() => setFilter({ years: on ? null : [d, d + 9] })}>{decade(d, t)}</Chip>;
          })}
        </div>
        <div className="row years" key={`${from}-${to}`}>
          <label>{t('from')}<input className="field" inputMode="numeric" maxLength={4} placeholder="1605" defaultValue={from || ''} onChange={(e) => (e.target.value.length === 4 || !e.target.value) && year(0, e.target.value)} /></label>
          <label>{t('to')}<input className="field" inputMode="numeric" maxLength={4} placeholder="1967" defaultValue={to === 9999 ? '' : to} onChange={(e) => (e.target.value.length === 4 || !e.target.value) && year(1, e.target.value)} /></label>
        </div>
      </section>
      <Facet title={t('tags')} list={o.tags} chosen={f.tags} name={(v) => v} pick={(tags) => setFilter({ tags })} />
      <Facet title={t('progress')} list={o.status} chosen={f.status} name={(v) => t(v as Key)} pick={(v) => setFilter({ status: v as Filter['status'] })} />
      <Facet title={t('publisher')} list={o.publishers} chosen={f.publishers} name={(v) => v} pick={(publishers) => setFilter({ publishers })} search={t('findPublisher')} />
      {o.langs.length > 1 && <Facet title={t('textLang')} list={o.langs} chosen={f.langs} name={langName} pick={(langs) => setFilter({ langs })} />}
      <div className="row sticky">
        <button className="btn quiet" disabled={!active(f)} onClick={() => setFilter({ ...NONE, q: f.q })}>{t('clearFilters')}</button>
        <button className="btn main grow" onClick={onClose}>{found === 1 ? t('showOne') : found ? t('showN', { n: found }) : t('showNone')}</button>
      </div>
    </Sheet>
  );
}
