import { useEffect, useState } from 'react';
import { coverUrl, type Wish } from '../lib/catalog';
import { genreName, useT } from '../lib/i18n';
import { library } from '../lib/library';
import { useSettings } from '../lib/settings';
import { useStore } from '../lib/store';
import { fitting, similar, type Suggestion } from '../lib/suggest';
import type { DocMeta } from '../lib/types';
import { Generated } from './Cover';
import { Sheet } from './kit';

function Book({ s, open }: { s: Suggestion; open: () => void }) {
  const t = useT();
  const [bare, setBare] = useState(!s.cover);
  const why = s.why.author ? t('sameAuthor') : s.why.genre ? t('moreOf', { g: genreName(s.why.genre).toLowerCase() }) : '';
  return (
    <li>
      <button className="tip" onClick={open} aria-label={t('aboutBook', { t: s.title })}>
        <span className="cover">{bare ? <Generated title={s.title} author={s.author} /> : <img src={coverUrl(s.cover!)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBare(true)} onLoad={(e) => e.currentTarget.naturalWidth < 10 && setBare(true)} />}</span>
        <b>{s.title}</b>
        <small>{[s.author, s.year].filter(Boolean).join(' · ')}</small>
        {why && <em>{why}</em>}
      </button>
    </li>
  );
}

function About({ s, onClose }: { s: Suggestion; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={s.title} onClose={onClose}>
      <p>{[s.author, s.year].filter(Boolean).join(' · ')}</p>
      {s.genres.length > 0 && <p className="hint">{s.genres.map(genreName).join(', ')}</p>}
      <p className="hint">{t('notYours')}</p>
    </Sheet>
  );
}

/** Books that are not in the library: like the one being read, or like what the filter asks for. */
export function Suggestions({ like, wish, title, wait = !!wish }: { like?: DocMeta; wish?: Wish | null; title: string; wait?: boolean }) {
  const on = useSettings((s) => s.catalog);
  const lang = useSettings((s) => s.uiLang);
  const docs = useStore(library, (s) => s.docs);
  // While it is on its way, null.
  const [list, setList] = useState<Suggestion[] | null>([]);
  const [open, setOpen] = useState<Suggestion | null>(null);
  const key = like ? `${like.id}|${like.author}|${like.genres}|${like.year}|${lang}` : JSON.stringify(wish);
  useEffect(() => {
    const ctl = new AbortController();
    if (!on || (!like && !wish)) return setList([]);
    setList(null);
    // Someone still choosing filters should not send a question with every tap.
    const id = setTimeout(() => void (like ? similar(like, docs, lang, ctl.signal) : fitting(wish!, docs, ctl.signal)).then((l) => !ctl.signal.aborted && setList(l)).catch(() => !ctl.signal.aborted && setList([])), like ? 0 : 500);
    return () => {
      clearTimeout(id);
      ctl.abort();
    };
  }, [key, on, docs.length]);
  if (!list && wait)
    return (
      <section className="tips" aria-busy="true">
        <h2 className="title">{title}</h2>
        <ul className="wait">{[0, 1, 2].map((i) => <li key={i}><span className="cover" /></li>)}</ul>
      </section>
    );
  if (!list?.length) return null;
  return (
    <section className="tips">
      <h2 className="title">{title}</h2>
      <ul>{list.map((s) => <Book key={s.work} s={s} open={() => setOpen(s)} />)}</ul>
      {open && <About s={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
