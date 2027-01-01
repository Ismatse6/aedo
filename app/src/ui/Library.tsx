import { useMemo, useState } from 'react';
import { active, arrange, NONE, options, setFilter, shelve, view, wishOf, type Filter } from '../lib/filters';
import { duration, t as tr, useT } from '../lib/i18n';
import { library, removeDoc, toast } from '../lib/library';
import { notes, notesOf } from '../lib/notes';
import { exportMp3 } from '../lib/offline';
import { CPS, openDoc, patchDoc, play, player, closeDoc, restart } from '../lib/player';
import { lastPage, paged, pagesOf } from '../lib/pages';
import { settings, useSettings } from '../lib/settings';
import { shelf, shelfServer } from '../lib/shared';
import { moment } from '../lib/sign';
import { useStore } from '../lib/store';
import { reading } from '../lib/waiting';
import type { DocMeta } from '../lib/types';
import { Cover } from './Cover';
import { Download, downloadLabel, useSaving } from './Download';
import { Details, toggleFavorite } from './Details';
import { Chip, FilterSheet, FORM, parts } from './Filters';
import { Icon, Lyre } from './icons';
import { IconButton, MenuButton, type MenuItem } from './kit';
import { hideItems } from './Family';
import { shareItems, Tabs } from './Shared';
import { askWithNotes, showNotes } from './Notes';
import { Suggestions } from './Suggestions';
import { MyView, Shelves, ViewButton } from './View';
import { go } from './router';

export function timeLeft(d: DocMeta, rate: number, t = tr): string {
  if (d.finishedAt) return t('finishedLabel');
  const left = (d.chars / CPS / rate) * (1 - d.progress);
  if (left < 30) return t('lessMin').replace(/^./, (c) => c.toUpperCase());
  return t(d.progress > 0.003 ? 'left' : 'about', { t: duration(left, t) });
}

/** How many pages it has and, once it has been started, the one reached. */
export function pagesText(d: DocMeta, t = tr): string | null {
  const n = pagesOf(d);
  if (!n) return null;
  return d.progress > 0.003 && !d.finishedAt ? t('page', { n: lastPage(d)!, t: n }) : t(paged(d) ? 'pages' : 'aboutPages', { n }).replace(/^./, (c) => c.toUpperCase());
}

export async function deleteWithUndo(d: DocMeta) {
  if (notesOf(d.id).length) return askWithNotes(d, () => void remove(d));
  await remove(d);
}

async function remove(d: DocMeta) {
  if (player.get().doc?.id === d.id) closeDoc();
  const undo = await removeDoc(d.id).catch((e) => {
    console.error(e);
    toast(tr('delFailed', { t: d.title }), 'error');
  });
  if (!undo) return;
  toast(tr('deleted', { t: d.title }), 'info', { label: tr('undo'), run: () => void undo() });
}

export function docMenu(d: DocMeta, t: typeof tr, details: () => void, audio: () => void, hasServer: boolean): MenuItem[] {
  const last: MenuItem = { label: t('del'), icon: 'trash', danger: true, run: () => void deleteWithUndo(d) };
  if (d.waiting) return [
    { label: t('details'), icon: 'info', run: details },
    { label: t(d.favorite ? 'unfavorite' : 'favorite'), icon: d.favorite ? 'starOn' : 'star', run: () => void toggleFavorite(d) },
    last,
  ];
  const n = notesOf(d.id).length;
  return [
    { label: n ? t('notesCount', { n }) : t('notes'), icon: 'note', run: () => showNotes(d.id) },
    { label: t('details'), icon: 'info', run: details },
    { label: t(d.favorite ? 'unfavorite' : 'favorite'), icon: d.favorite ? 'starOn' : 'star', run: () => void toggleFavorite(d) },
    d.finishedAt || d.progress > 0 || d.within
      ? { label: t('markUnread'), icon: 'restart', run: () => void restart(d.id) }
      : { label: t('markFinished'), icon: 'check', run: () => void patchDoc(d.id, { finishedAt: moment(), progress: 1, stop: { chapter: 0, block: 0, from: 0, at: moment() } }) },
    ...(hasServer || d.saved ? [{ label: downloadLabel(d, t), icon: 'download', run: audio }, { label: t('exportAudio'), icon: 'music', run: () => void exportMp3(d.id) }] : []),
    ...shareItems(d, t),
    ...hideItems(d, t),
    last,
  ];
}

function Card({ doc }: { doc: DocMeta }) {
  const t = useT();
  const rate = useSettings((s) => s.rate);
  const hasServer = useSettings((s) => s.servers.length > 0);
  const saving = useSaving(doc);
  // Its menu says how many it has.
  useStore(notes, (s) => notesOf(doc.id, s.list).length);
  const now = useStore(reading, (s) => (s.id === doc.id ? s.progress : -1));
  const [card, setCard] = useState(false);
  const [audio, setAudio] = useState(false);
  const w = doc.waiting;
  return (
    <li className={w ? `doc waits${w.why ? '' : now < 0 ? ' queued' : ' now'}` : 'doc'}>
      <a href={`#/read/${doc.id}`} aria-label={t('openDoc', { t: doc.title })}>
        <Cover doc={doc} progress />
        {w && !w.why && now >= 0 && <span className="busy"><Lyre size={30} live /></span>}
        {doc.favorite && <span className="fav"><Icon name="starOn" size={17} /><span className="sr">{t('isFavorite')}</span></span>}
        {doc.saved?.done && <span className="fav here"><Icon name="download" size={16} /><span className="sr">{t('savedHere')}</span></span>}
        <div className="foot">
          <h2>{doc.title}</h2>
          {doc.author && <p className="by">{doc.author}</p>}
          {!w && !saving && pagesText(doc, t) && <p>{pagesText(doc, t)}</p>}
          <p>{w ? t(w.why === 'scanned' ? 'isScan' : w.why ? 'cantRead' : now >= 0 ? 'readingNow' : 'inLine', { p: Math.round(now * 100) }) : saving ?? timeLeft(doc, rate, t)}</p>
        </div>
      </a>
      <span className="menu-at">
        <MenuButton label={t('more')} items={docMenu(doc, t, () => setCard(true), () => setAudio(true), hasServer)}>
          <Icon name="more" />
        </MenuButton>
      </span>
      {card && <Details id={doc.id} onClose={() => setCard(false)} />}
      {audio && <Download id={doc.id} onClose={() => setAudio(false)} />}
    </li>
  );
}

function Resume({ doc }: { doc: DocMeta }) {
  const t = useT();
  const rate = useSettings((s) => s.rate);
  const playing = useStore(player, (s) => s.playing && s.doc?.id === doc.id);
  return (
    <section className="resume" aria-label={t('continueListening')}>
      <a href={`#/read/${doc.id}`} tabIndex={-1} aria-hidden="true">
        <Cover doc={doc} progress />
      </a>
      <div>
        <p>{t('continueListening')}</p>
        <h2 className="title">
          <a href={`#/read/${doc.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{doc.title}</a>
        </h2>
        {doc.author && <p className="who"><span>{doc.author}</span></p>}
        <p>{[pagesText(doc, t), timeLeft(doc, rate, t)].filter(Boolean).join(' · ')}</p>
      </div>
      <button
        className="go"
        aria-label={t(playing ? 'pause' : 'play')}
        onClick={async () => {
          if (playing) return (await import('../lib/player')).pause();
          if (await openDoc(doc.id)) await play();
        }}
      >
        <Icon name={playing ? 'pause' : 'play'} size={28} />
      </button>
    </section>
  );
}

/** One tap for what is asked for most often. The rest is in the filter sheet. */
function Quick({ docs, f }: { docs: DocMeta[]; f: Filter }) {
  const t = useT();
  const o = useMemo(() => options(docs), [docs]);
  const fav = docs.some((d) => d.favorite);
  const has = (list: { value: string }[], v: string) => list.some((x) => x.value === v);
  const chosen = parts(f, t).filter((p) => !Object.keys(p.off).some((k) => k === 'favorite' || k === 'saved' || k === 'status' || k === 'forms'));
  const flip = <T,>(l: T[], v: T) => (l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);
  return (
    <div className="quick" role="group" aria-label={t('filters')}>
      {chosen.map((p) => <Chip key={p.label} on x onClick={() => setFilter(p.off)}>{p.label}</Chip>)}
      {(fav || f.favorite) && <Chip on={f.favorite} onClick={() => setFilter({ favorite: !f.favorite })}><Icon name="starOn" size={15} />{t('favorites')}</Chip>}
      {(docs.some((d) => d.saved?.have) || f.saved) && <Chip on={f.saved} onClick={() => setFilter({ saved: !f.saved })}><Icon name="download" size={15} />{t('saved')}</Chip>}
      {(['reading', 'unread', 'finished'] as const).filter((s) => (o.status.length > 1 && has(o.status, s)) || f.status.includes(s)).map((s) => <Chip key={s} on={f.status.includes(s)} onClick={() => setFilter({ status: flip(f.status, s) })}>{t(s)}</Chip>)}
      {o.forms.length > 1 || f.forms.length ? (['book', 'paper', 'article', 'document'] as const).filter((s) => has(o.forms, s) || f.forms.includes(s)).map((s) => <Chip key={s} on={f.forms.includes(s)} onClick={() => setFilter({ forms: flip(f.forms, s) })}>{t(FORM[s])}</Chip>) : null}
    </div>
  );
}

export function Library({ onAdd, onSample }: { onAdd: () => void; onSample: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { docs, loaded, importing } = useStore(library, (s) => s);
  const f = useStore(view, (s) => s.filter);
  const { group, sort, layout, resume: goesOn, tips } = useSettings((s) => s.library);
  const [sheet, setSheet] = useState(false);
  const there = useSettings(shelfServer);
  const books = useStore(shelf, (s) => (there ? s.books.length : 0));

  const resume = useMemo(
    () => [...docs].filter((d) => d.openedAt && !d.finishedAt && d.progress > 0.002).sort((a, b) => b.openedAt! - a.openedAt!)[0],
    [docs],
  );
  const list = useMemo(() => shelve(arrange(docs, f, sort), group, sort), [docs, f, sort, group, lang]);
  // The book opened last is the best clue of what comes next.
  const lastBook = useMemo(() => docs.filter((d) => d.form === 'book' && (d.author || d.genres?.length)).sort((a, b) => Math.max(b.openedAt ?? 0, b.addedAt) - Math.max(a.openedAt ?? 0, a.addedAt))[0], [docs]);

  if (!loaded) return <div className="scroll" />;
  if (!docs.length && !importing.length)
    return (
      <div className="scroll">
        <div className="page empty">
          <Lyre size={84} />
          <h1 className="title">{t('emptyTitle')}</h1>
          <p>{t('emptyBody')}</p>
          <div className="acts">
            <button className="btn main" onClick={onAdd}><Icon name="plus" size={19} />{t('add')}</button>
            <button className="btn" onClick={onSample}>{t('trySample')}</button>
          </div>
          {books > 0 && <button className="btn" onClick={() => go('/shared')}><Icon name="server" size={19} />{t(books === 1 ? 'seeShelfOne' : 'seeShelf', { n: books, s: there!.name })}</button>}
          <button className="linkish" lang={lang === 'en' ? 'es' : 'en'} onClick={() => settings.set({ uiLang: lang === 'en' ? 'es' : 'en' })}>{lang === 'en' ? 'Español' : 'English'}</button>
        </div>
      </div>
    );

  const n = active(f);
  const filtering = n > 0 || !!f.q.trim();
  const wish = wishOf(f, lang);
  return (
    <div className="scroll">
      <div className="page">
        <header className="head">
          <h1 className="title">{t('library')}</h1>
          <button className="btn main" onClick={onAdd}><Icon name="plus" size={19} />{t('add')}</button>
        </header>
        <Tabs at="mine" />
        {resume && goesOn && !filtering && <Resume doc={resume} />}
        {(docs.length > 1 || filtering) && (
          <>
            <div className="filters">
              <div className="find">
                <Icon name="search" size={18} />
                <input className="field" type="search" placeholder={t('search')} aria-label={t('search')} value={f.q} onChange={(e) => setFilter({ q: e.target.value })} />
              </div>
              <button className="btn" aria-label={n ? `${t('filters')}: ${n}` : t('filters')} aria-haspopup="dialog" onClick={() => setSheet(true)}><Icon name="filter" size={19} /><span className="lbl">{t('filters')}</span>{n > 0 && <span className="count">{n}</span>}</button>
              <ViewButton>{(close) => <MyView onClose={close} />}</ViewButton>
            </div>
            <Quick docs={docs} f={f} />
          </>
        )}
        <Shelves list={list} layout={layout} first={importing.map((i) => (
            <li key={i.id} className="importing">
              <div className="cover"><Lyre size={54} live /></div>
              <p className="hint">{t(i.stage === 'reader' ? 'installingReader' : i.stage === 'scan' ? 'scanning' : 'importing', { n: i.name })}{i.stage === 'scan' && ` ${t('percent', { n: Math.round(i.progress * 100) })}`}</p>
              <div className="meter"><i style={{ width: `${Math.max(4, i.progress * 100)}%` }} /></div>
              {i.stage && <button className="btn small quiet" onClick={i.cancel}>{t('cancel')}</button>}
            </li>
          ))}>
          {(d) => <Card doc={d} />}
        </Shelves>
        {!list.length && !importing.length && filtering && (
          <div className="none">
            <p>{f.q.trim() ? t('noResults', { q: f.q.trim() }) : t('noneFit')}</p>
            <button className="btn small" onClick={() => setFilter(NONE)}>{t('clearFilters')}</button>
          </div>
        )}
        {filtering ? !f.q.trim() && <Suggestions wish={wish} title={t(list.length ? 'alsoFit' : 'theseFit')} /> : lastBook && tips && <Suggestions like={lastBook} title={t('becauseOf', { t: lastBook.title })} />}
      </div>
      {sheet && <FilterSheet onClose={() => setSheet(false)} />}
    </div>
  );
}

export function MiniPlayer() {
  const t = useT();
  const { doc, playing, waiting, content, chapter } = useStore(player, (s) => s);
  const progress = useStore(library, (l) => l.docs.find((d) => d.id === doc?.id)?.progress ?? 0);
  if (!doc) return null;
  return (
    <div className="mini">
      <i style={{ width: `${progress * 100}%` }} />
      <button className={`playbtn ${waiting ? 'wait' : ''}`} aria-label={t(playing ? 'pause' : 'play')} onClick={() => void import('../lib/player').then((p) => p.toggle())}>
        <Icon name={playing ? 'pause' : 'play'} size={21} />
      </button>
      <a href={`#/read/${doc.id}`}>
        <b>{doc.title}</b>
        <small>{content?.chapters[chapter]?.title || doc.author || t('percent', { n: Math.round(progress * 100) })}</small>
      </a>
      <IconButton icon="close" label={t('close')} onClick={closeDoc} />
    </div>
  );
}

export { go };
