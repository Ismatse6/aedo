import { useEffect, useRef, useState } from 'react';
import { bring, look, mayBring, mineOf, NoEpub, TONGUES, type Found } from '../lib/gutenberg';
import { langName, uiLang, useT } from '../lib/i18n';
import { library } from '../lib/library';
import { ParseError } from '../lib/parse';
import { ServerError } from '../lib/server';
import { useSettings } from '../lib/settings';
import { useStore } from '../lib/store';
import { Icon } from './icons';
import { go } from './router';

/** Inside Add: free books, which are looked for only when the person asks. */
export function Gutenberg({ onClose }: { onClose: () => void }) {
  const t = useT();
  const able = useSettings(mayBring);
  const docs = useStore(library, (l) => l.docs);
  const [q, setQ] = useState('');
  const [lang, setLang] = useState<string>(uiLang());
  const [found, setFound] = useState<{ q: string; lang: string; books: Found[]; next?: number } | null>(null);
  /** What is on its way: a search, or a book. */
  const [busy, setBusy] = useState<'look' | number | null>(null);
  const [err, setErr] = useState('');
  const control = useRef<AbortController>(null);
  useEffect(() => () => control.current?.abort(), []);

  const run = async (what: 'look' | number, f: (signal: AbortSignal) => Promise<void>) => {
    control.current?.abort();
    const { signal } = (control.current = new AbortController());
    setBusy(what);
    setErr('');
    try {
      await f(signal);
    } catch (e) {
      if (signal.aborted) return;
      console.error(e);
      const quota = (e as Error).name === 'QuotaExceededError';
      setErr(e instanceof NoEpub ? t('gutNoEpub') : quota ? t('err_storage') : e instanceof ParseError ? t(`err_${e.problem}`, { n: '' }) : e instanceof ServerError && e.problem !== 'failed' ? t(`p_${e.problem}`) : t('gutFailed'));
    }
    if (!signal.aborted) setBusy(null);
  };
  const search = (o: { q: string; lang: string; books: Found[] }, from = 1) =>
    run('look', async (signal) => {
      const r = await look(o.q, o.lang, from, signal);
      if (signal.aborted) return;
      setFound({ ...o, books: [...o.books, ...r.books.filter((b) => !o.books.some((x) => x.id === b.id))], next: r.next });
    });
  const pick = (b: Found) =>
    run(b.id, async (signal) => {
      const d = await bring(b, signal);
      if (signal.aborted) return;
      onClose();
      go(`/read/${d.id}`);
    });

  if (!able)
    return (
      <>
        <p>{t('gutNeeds')}</p>
        <div className="row end"><button className="btn main" onClick={() => { onClose(); go('/connect'); }}>{t('connect')}</button></div>
      </>
    );
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => {
        e.preventDefault();
        // The keyboard of a phone would cover what is found.
        (document.activeElement as HTMLElement | null)?.blur();
        void search({ q, lang, books: [] });
      }}>
        <input className="field" type="search" autoFocus required maxLength={200} placeholder={t('gutWhat')} aria-label={t('gutWhat')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row">
          <select className="field" style={{ flex: 1, width: 'auto', minWidth: 0 }} aria-label={t('textLang')} value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="">{t('gutAny')}</option>
            {TONGUES.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
          </select>
          <button className="btn main" disabled={!!busy || !q.trim()}>{busy === 'look' ? <span className="spin" /> : <Icon name="search" size={18} />}{t('search')}</button>
        </div>
        {!found && <p className="hint">{t('gutHint')}</p>}
      </form>
      {err && <p className="err" role="alert">{err}</p>}
      {found && !found.books.length && !busy && <p role="status">{t('gutNone')}</p>}
      {!!found?.books.length && (
        <div className="choices">
          {found.books.map((b) => (
            <button key={b.id} className="choice" disabled={!!busy} aria-busy={busy === b.id} onClick={() => void pick(b)}>
              {busy === b.id ? <span className="spin" /> : <Icon name={mineOf(b.id, docs) ? 'check' : 'plus'} size={20} />}
              <span>
                <b>{b.title}</b>
                <small>{busy === b.id ? t('gutBringing') : [b.author, !found.lang && b.lang && langName(b.lang), mineOf(b.id, docs) && t('gutHave')].filter(Boolean).join(' · ')}</small>
              </span>
            </button>
          ))}
          {found.next && <button className="btn" disabled={!!busy} onClick={() => void search(found, found.next)}>{busy === 'look' ? <span className="spin" /> : t('gutMore')}</button>}
        </div>
      )}
    </div>
  );
}
