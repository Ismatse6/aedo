import { useEffect, useMemo, useState } from 'react';
import { GENRES } from '../lib/books';
import { enrich, update } from '../lib/enrich';
import { NONE, options, setFilter } from '../lib/filters';
import { duration, genreName, langName, useT, type Key } from '../lib/i18n';
import { library } from '../lib/library';
import { CPS } from '../lib/player';
import { lastPage, paged, pagesOf } from '../lib/pages';
import { useSettings } from '../lib/settings';
import { useStore } from '../lib/store';
import type { DocForm, DocMeta } from '../lib/types';
import { Cover } from './Cover';
import { Download, downloadLabel } from './Download';
import { Chip, decade } from './Filters';
import { Icon } from './icons';
import { Segmented, Sheet } from './kit';
import { go } from './router';
import { Suggestions } from './Suggestions';

export const ONE: Record<DocForm, Key> = { book: 'aBook', paper: 'aPaper', article: 'anArticle', document: 'aDocument' };

export const toggleFavorite = (d: DocMeta) => update(d.id, (x) => ({ favorite: !x.favorite || undefined }));

function TagEditor({ d }: { d: DocMeta }) {
  const t = useT();
  const docs = useStore(library, (s) => s.docs);
  const [text, setText] = useState('');
  const mine = d.tags ?? [];
  const known = useMemo(() => options(docs).tags.map((o) => o.value), [docs]);
  const others = known.filter((k) => !mine.includes(k) && k.toLowerCase().includes(text.trim().toLowerCase())).slice(0, 8);
  const set = (tags: string[]) => void update(d.id, () => ({ tags: tags.length ? tags : undefined }));
  const add = (raw: string) => {
    const tag = raw.replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    // "Sea" and "sea" are the same tag.
    const same = known.find((k) => k.toLowerCase() === tag.toLowerCase()) ?? tag;
    if (tag && !mine.includes(same)) set([...mine, same]);
    setText('');
  };
  return (
    <section className="facet">
      <h3>{t('tags')}</h3>
      {(mine.length > 0 || others.length > 0) && (
        <div className="chips">
          {mine.map((x) => <Chip key={x} on x onClick={() => set(mine.filter((y) => y !== x))}>{x}</Chip>)}
          {others.map((x) => <Chip key={x} onClick={() => add(x)}>{x}</Chip>)}
        </div>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); add(text); }}>
        <input className="field" placeholder={t('newTag')} aria-label={t('newTag')} value={text} maxLength={40} enterKeyHint="done" onChange={(e) => (e.target.value.endsWith(',') ? add(e.target.value) : setText(e.target.value))} />
        <button className="btn" style={{ minHeight: 44 }} disabled={!text.trim()}>{t('add')}</button>
      </form>
    </section>
  );
}

function Edit({ d, done }: { d: DocMeta; done: () => void }) {
  const t = useT();
  const [v, set] = useState({ title: d.title, author: d.author ?? '', year: d.year ? String(d.year) : '', publisher: d.publisher ?? '', form: d.form ?? 'document', genres: d.genres ?? [] });
  const [all, setAll] = useState(false);
  const field = (k: 'title' | 'author' | 'publisher') => (
    <label className="label">{t(k === 'title' ? 'titleField' : k)}<input className="field" value={v[k]} maxLength={300} onChange={(e) => set({ ...v, [k]: e.target.value })} /></label>
  );
  const save = () => {
    const next = { title: v.title.trim() || d.title, author: v.author.trim() || undefined, year: Number(v.year) || undefined, publisher: v.publisher.trim() || undefined, form: v.form, genres: v.genres.length ? v.genres : undefined };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => String(next[k] ?? '') !== String(d[k] ?? ''));
    if (changed.length) {
      // A better title or author may be what the catalogue needed to find it.
      const retry = (changed.includes('title') || changed.includes('author') || changed.includes('form')) && !d.work;
      void update(d.id, (x) => ({ ...next, named: false, own: [...new Set([...(x.own ?? []), ...changed])], ...(retry && { looked: undefined }) })).then(() => void (retry && enrich()));
    }
    done();
  };
  return (
    <form style={{ display: 'grid', gap: 16 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
      {field('title')}
      {field('author')}
      <div className="row" style={{ alignItems: 'end' }}>
        <label className="label" style={{ width: 110 }}>{t('year')}<input className="field" inputMode="numeric" maxLength={4} value={v.year} onChange={(e) => set({ ...v, year: e.target.value.replace(/\D/g, '') })} /></label>
        <div className="grow">{field('publisher')}</div>
      </div>
      <Segmented label={t('kind')} value={v.form} onChange={(form) => set({ ...v, form })} options={(Object.keys(ONE) as DocForm[]).map((value) => ({ value, label: t(ONE[value]) }))} />
      {v.form === 'book' && (
        <section className="facet">
          <h3>{t('genre')}</h3>
          <div className="chips">
            {GENRES.filter((g) => all || v.genres.includes(g)).map((g) => <Chip key={g} on={v.genres.includes(g)} onClick={() => set({ ...v, genres: v.genres.includes(g) ? v.genres.filter((x) => x !== g) : [...v.genres, g] })}>{genreName(g)}</Chip>)}
            {!all && <button type="button" className="chip more" onClick={() => setAll(true)}>{t('choose')}</button>}
          </div>
        </section>
      )}
      <div className="row end">
        <button type="button" className="btn quiet" onClick={done}>{t('cancel')}</button>
        <button className="btn main" disabled={!v.title.trim()}>{t('save')}</button>
      </div>
    </form>
  );
}

/** The card of a document. Its author, year and genre lead to the others that share them. */
export function Details({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const d = useStore(library, (s) => s.docs.find((x) => x.id === id));
  const rate = useSettings((s) => s.rate);
  const [editing, setEditing] = useState(false);
  const [audio, setAudio] = useState(false);
  const hasServer = useSettings((s) => s.servers.length > 0);
  useEffect(() => {
    if (d?.form === 'book' && !d.looked) void enrich(id);
  }, [id]);
  if (!d) return null;
  const show = (f: Parameters<typeof setFilter>[0]) => {
    setFilter({ ...NONE, ...f });
    onClose();
    go('/');
  };
  const pages = d.waiting ? d.pages : pagesOf(d);
  const from = d.year ? Math.floor(d.year / 10) * 10 : 0;
  return (
    <Sheet wide calm title={t(editing ? 'editDetails' : ONE[d.form ?? 'document'])} onClose={onClose}>
      {editing ? <Edit d={d} done={() => setEditing(false)} /> : (
        <>
          <div className="card-top">
            <Cover doc={d} />
            <div>
              <h3 className="title">{d.title}</h3>
              {d.author && <p><button className="linkish" onClick={() => show({ authors: [d.author!] })}>{d.author}</button></p>}
              <p className="hint">{[d.publisher, pages && (d.progress > 0.003 && !d.finishedAt ? t('page', { n: lastPage(d)!, t: pages }) : t(paged(d) ? 'pages' : 'aboutPages', { n: pages })), langName(d.lang), duration(d.chars / CPS / rate, t)].filter(Boolean).join(' · ')}</p>
              <div className="row wrap" style={{ marginTop: 12, gap: 8 }}>
                <button className="btn small" aria-pressed={!!d.favorite} onClick={() => void toggleFavorite(d)}><Icon name={d.favorite ? 'starOn' : 'star'} size={18} />{t(d.favorite ? 'isFavorite' : 'favorite')}</button>
                <button className="btn small quiet" onClick={() => setEditing(true)}><Icon name="pencil" size={17} />{t('edit')}</button>
                {!d.waiting && (hasServer || d.saved) && <button className="btn small quiet" onClick={() => setAudio(true)}><Icon name="download" size={18} />{downloadLabel(d, t)}</button>}
              </div>
            </div>
          </div>
          {(d.year || d.genres?.length) && (
            <div className="chips" role="group" aria-label={t('seeOthers')}>
              {d.year && <Chip onClick={() => show({ years: [d.year!, d.year!] })}>{d.year}</Chip>}
              {d.year && <Chip onClick={() => show({ years: [from, from + 9] })}>{decade(from, t)}</Chip>}
              {d.genres?.map((g) => <Chip key={g} onClick={() => show({ genres: [g] })}>{genreName(g)}</Chip>)}
            </div>
          )}
          <TagEditor d={d} />
          {audio && <Download id={id} onClose={() => setAudio(false)} />}
          {d.form === 'book' && <Suggestions like={d} wait title={t('youMayLike')} />}
        </>
      )}
    </Sheet>
  );
}
