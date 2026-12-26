import { useEffect, useMemo, useRef, useState } from 'react';
import { arrange, NONE, shelve } from '../lib/filters';
import { bytes, duration, t as tr, uiLang, useT, type Key } from '../lib/i18n';
import { importFiles, library, toast } from '../lib/library';
import { paged, pagesOf } from '../lib/pages';
import { ACCEPT } from '../lib/parse';
import { CPS } from '../lib/player';
import { getPrivate, ServerError, setLimit, type PrivateBook } from '../lib/server';
import { activeServer, settings, useSettings } from '../lib/settings';
import { bookOf, going, loadShelf, mayHide, mayUnshare, mineOf, share, shelf, shelfServer, stopSharing, take, turn, unshare } from '../lib/shared';
import { refreshServer, status } from '../lib/speech';
import { Store, useStore } from '../lib/store';
import type { DocMeta, SharedBook, Sort } from '../lib/types';
import { Cover, TheirCover } from './Cover';
import { Download } from './Download';
import { Icon, Lyre } from './icons';
import { MenuButton, Segmented, Sheet, Switch, type MenuItem } from './kit';
import { go } from './router';
import { UploadNote } from './Uploads';
import { Shelves, SORTS, TheirView, useTheirView, ViewButton } from './View';

/** Mine and those of the server. Only when the server can keep books. */
export function Tabs({ at }: { at: 'mine' | 'shared' }) {
  const t = useT();
  const s = useSettings(shelfServer);
  const n = useStore(shelf, (x) => x.books.length);
  if (!s) return null;
  return (
    <nav className="seg shelves" aria-label={t('library')}>
      <a href="#/" aria-current={at === 'mine' ? 'page' : undefined}>{t('mine')}</a>
      <a href="#/shared" aria-current={at === 'shared' ? 'page' : undefined}><Icon name="server" size={17} /><span>{s.name}</span>{n > 0 && <small>{n}</small>}</a>
    </nav>
  );
}

/** Whether what is added also goes to the server. */
export function AlsoShare() {
  const t = useT();
  const s = useSettings(shelfServer);
  const on = useSettings((x) => x.autoShare);
  // Who sees it is said right below.
  const said = useSettings(mayHide) && on;
  return s && !s.noUpload && (
    <div>
      <Switch label={t('alsoShare', { s: s.name })} hint={said ? undefined : t('alsoShareHint')} checked={on} onChange={(autoShare) => settings.set({ autoShare })} />
      {on && <WhoSees />}
    </div>
  );
}

const onlyMe = (t: typeof tr) => t(shelfServer()?.use === 'family' ? 'seeMeHint' : 'seeDeviceHint');

/** Whether what is uploaded is for everyone or only for me. It remembers it. */
function WhoSees() {
  const t = useT();
  const may = useSettings(mayHide);
  const mine = useSettings((x) => x.shareMine);
  if (!may) return null;
  return (
    <div className="whosees">
      <span>{t('whoSees')}</span>
      <Segmented label={t('whoSees')} value={mine ? 'me' : 'all'} onChange={(v) => settings.set({ shareMine: v === 'me' })} options={[{ value: 'all', label: t('seeAll') }, { value: 'me', label: t('seeMe') }]} />
      <p className="hint">{mine ? onlyMe(t) : t('seeAllHint')}</p>
    </div>
  );
}

/** The book that may be taken off the server, once the person confirms it, or the document that is going up once they say for whom. */
const asked = new Store<{ book: Pick<SharedBook, 'id' | 'title' | 'private'> | null; up: DocMeta | null }>({ book: null, up: null });
const ask = (book: (typeof asked extends Store<infer S> ? S : never)['book']) => asked.set({ book });

function AskUp({ d }: { d: DocMeta }) {
  const t = useT();
  const s = useSettings(shelfServer);
  if (!s) return null;
  const up = (mine: boolean) => { asked.set({ up: null }); void share([d.id], mine); };
  return (
    <Sheet title={t('shareTo', { s: s.name })} onClose={() => asked.set({ up: null })}>
      <p>{t('whoSeesAsk', { t: d.title })}</p>
      <div className="choices">
        <button className="choice" onClick={() => up(false)}><Icon name="family" size={24} /><span><b>{t('seeAll')}</b><small>{t('seeAllHint')}</small></span></button>
        <button className="choice" onClick={() => up(true)}><Icon name="lock" size={24} /><span><b>{t('seeMe')}</b><small>{onlyMe(t)}</small></span></button>
      </div>
    </Sheet>
  );
}

export function AskUnshare() {
  const t = useT();
  const { book, up } = useStore(asked, (x) => x);
  const s = useSettings(shelfServer);
  if (up) return <AskUp d={up} />;
  if (!book || !s) return null;
  const yes = async () => {
    ask(null);
    try {
      await unshare(book);
      toast(t('unshared', { t: book.title, s: s.name }));
    } catch (e) {
      toast(e instanceof ServerError && e.problem === 'failed' && e.detail ? e.detail : t(e instanceof ServerError ? (`p_${e.problem}` as Key) : 'p_failed'), 'error');
    }
  };
  return (
    <Sheet title={t('unshareAsk', { t: book.title, s: s.name })} onClose={() => ask(null)}>
      <p>{t(book.private ? 'unshareMine' : 'unshareBody')}</p>
      <div className="row end">
        <button className="btn quiet" onClick={() => ask(null)}>{t('cancel')}</button>
        <button className="btn main" onClick={() => void yes()}>{t('unshare', { s: s.name })}</button>
      </div>
    </Sheet>
  );
}

/** Changing who sees a book that I uploaded. */
function turnItems(b: SharedBook, t: typeof tr): MenuItem[] {
  if (b.mine === false || !(b.private || (mayHide() && shelfServer()?.private))) return [];
  const run = async () => {
    try {
      await turn(b, !b.private);
      toast(t(b.private ? 'nowAll' : 'nowMine', { t: b.title }));
    } catch (e) {
      toast(e instanceof ServerError && e.detail ? e.detail : t('p_unreachable'), 'error');
    }
  };
  return [{ label: t(b.private ? 'turnAll' : 'turnMine'), icon: b.private ? 'family' : 'lock', run: () => void run() }];
}

/** What the menu of a document of mine says about the server. */
export function shareItems(d: DocMeta, t: typeof tr): MenuItem[] {
  const s = activeServer(settings.get());
  if (s?.kind !== 'aedo' || s.use === 'anonymous') return [];
  const book = bookOf(d);
  if (book) return mayUnshare(book) ? [...turnItems(book, t), { label: t('unshare', { s: s.name }), icon: 'server', run: () => ask(book) }] : [];
  if (s.noUpload) return [];
  return [{ label: t('shareTo', { s: s.name }), icon: 'upload', run: () => (s.library ? (mayHide() ? asked.set({ up: d }) : void share([d.id])) : toast(t(status.get().state === 'online' ? 'shareOld' : 'p_unreachable'), 'error')) }];
}

function Book({ b, mine }: { b: SharedBook; mine?: DocMeta }) {
  const t = useT();
  const s = useSettings(shelfServer)!;
  const rate = useSettings((x) => x.rate);
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState('');
  const get = async (then: (id: string) => void) => {
    setBusy(true);
    try {
      then(await take(b));
    } catch (e) {
      if (!(e instanceof ServerError)) console.error(e);
      toast((e as Error).name === 'QuotaExceededError' ? t('err_storage', { n: b.title }) : t('takeFailed', { t: b.title, d: e instanceof ServerError ? e.problem === 'failed' ? e.detail : t(`p_${e.problem}`) : '' }), 'error');
    } finally {
      setBusy(false);
    }
  };
  const pages = pagesOf(b);
  const may = useStore(status, (x) => mayUnshare(b, x.info));
  return (
    <li className="doc" aria-busy={busy}>
      <a href={mine ? `#/read/${mine.id}` : '#/shared'} aria-label={t('openDoc', { t: b.title })} onClick={(e) => { if (mine) return; e.preventDefault(); void get((id) => go(`/read/${id}`)); }}>
        <TheirCover book={b} mine={mine} />
        {busy && <span className="busy"><Lyre size={30} live /></span>}
        {mine && <span className="fav here"><Icon name="check" size={17} /><span className="sr">{t('inMine')}</span></span>}
        <div className="foot">
          <h2>{b.title}</h2>
          {b.author && <p className="by">{b.author}</p>}
          {pages && <p>{t(paged(b) ? 'pages' : 'aboutPages', { n: pages }).replace(/^./, (c) => c.toUpperCase())}</p>}
          <p>{t('about', { t: duration(b.chars / CPS / rate, t) })}</p>
          {b.private && <p className="only"><Icon name="lock" size={14} />{t('onlyYou')}</p>}
        </div>
      </a>
      <span className="menu-at">
        <MenuButton
          label={t('more')}
          items={[
            ...(mine ? [] : [{ label: t('keepMine'), icon: 'plus', run: () => void get(() => toast(t('kept', { t: b.title }))) }]),
            { label: t('downloadAudio'), icon: 'download', run: () => void get(setAudio) },
            ...turnItems(b, t),
            ...(may ? [{ label: t('unshare', { s: s.name }), icon: 'trash', danger: true, run: () => ask(b) }] : []),
          ]}
        ><Icon name="more" /></MenuButton>
      </span>
      {audio && <Download id={audio} onClose={() => setAudio('')} />}
    </li>
  );
}

const ROOM = [10, 25, 50, 100, 250, 500, 1000, 2000];

/** What the books of the server take, and the most they can take, which its administrator decides. */
export function ShelfRoom() {
  const t = useT();
  const s = useSettings(shelfServer);
  const info = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info : undefined));
  const [peek, setPeek] = useState(false);
  const l = info?.library;
  if (!s || !l?.limit) return null;
  const used = l.used ?? 0;
  const gb = l.limit / 1e9;
  const full = used / l.limit;
  const set = (n: number) => void setLimit(s, n).then(refreshServer).catch((e) => toast(e instanceof ServerError && e.detail ? e.detail : t('p_unreachable'), 'error'));
  return (
    <section className="set">
      <div className="grid-tight">
        <div className="row"><span className="grow">{t('roomUsed', { v: bytes(used), m: bytes(l.limit) })}</span><span className="hint">{t(l.books === 1 ? 'roomBook' : 'roomBooks', { n: l.books })}</span></div>
        <div className="meter" role="meter" aria-label={t('roomTitle', { s: s.name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(full * 100))}><i style={{ width: `${Math.min(100, full * 100)}%` }} /></div>
      </div>
      {info!.owner ? (
        <label className="setrow">
          {t('roomLimit')}
          <select className="field" style={{ width: 'auto' }} value={gb} onChange={(e) => set(Number(e.target.value))}>
            {[...new Set([...ROOM, gb])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{bytes(n * 1e9)}</option>)}
          </select>
        </label>
      ) : null}
      {!!l.hidden?.books && (
        <div className="setrow">
          <span>{t(l.hidden.books === 1 ? 'hiddenBook1' : 'hiddenBooks', { n: l.hidden.books, v: bytes(l.hidden.used) })}</span>
          <button className="btn small" onClick={() => setPeek(true)}>{t('see')}</button>
        </div>
      )}
      {peek && <Privates onClose={() => setPeek(false)} />}
      <p className="hint">{t(full >= 1 ? 'roomFull' : 'roomHint')} {l.free !== undefined && t('roomFree', { v: bytes(l.free) })}</p>
    </section>
  );
}

/** For its administrator, what the private books take and whose they are, never which ones. */
function Privates({ onClose }: { onClose: () => void }) {
  const t = useT();
  const s = useSettings(shelfServer);
  const rev = useStore(status, (x) => x.info?.library?.rev);
  const [list, setList] = useState<PrivateBook[] | null>(null);
  useEffect(() => {
    if (s) void getPrivate(s).then(setList).catch(() => onClose());
  }, [s?.id, rev]);
  return (
    <Sheet title={t('privates')} onClose={onClose}>
      <p className="hint">{t('privatesHint')}</p>
      {!list && <span className="spin" />}
      <ul className="devs">
        {list?.map((b) => (
          <li key={b.id} className="row wrap">
            <Icon name="lock" />
            <div className="grow"><b>{t('privateOf', { p: b.by })}</b><p className="hint">{bytes(b.size)} · {new Date(b.added * 1000).toLocaleDateString(uiLang(), { day: 'numeric', month: 'long' })}</p></div>
            <button className="btn small quiet danger" onClick={() => { onClose(); ask({ id: b.id, title: t('privateOf', { p: b.by }), private: true }); }}>{t('del')}</button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** Chooses which of mine go to the server. */
function Choose({ onClose }: { onClose: () => void }) {
  const t = useT();
  const s = useSettings(shelfServer);
  const docs = useStore(library, (x) => x.docs);
  const there = useStore(shelf, (x) => x);
  const [picked, pick] = useState<string[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const list = useMemo(() => arrange(docs.filter((d) => !d.waiting && !d.share && !bookOf(d, there)), NONE, 'title'), [docs, there.books]);
  if (!s) return null;
  const all = list.length > 0 && picked.length === list.length;
  return (
    <Sheet wide calm title={t('shareTo', { s: s.name })} onClose={onClose}>
      <WhoSees />
      <button className="choice" onClick={() => file.current!.click()}><Icon name="file" size={24} /><span><b>{t('shareFiles')}</b><small>{t('addFileHint')}</small></span></button>
      <input ref={file} type="file" hidden multiple accept={ACCEPT} onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        if (!files.length) return;
        onClose();
        void importFiles(files, going(s, settings.get().shareMine));
      }} />
      {list.length ? (
        <>
          <div className="row"><p className="hint grow">{t('sharePick')}</p>{list.length > 1 && <button className="linkish" onClick={() => pick(all ? [] : list.map((d) => d.id))}>{t(all ? 'chooseNone' : 'chooseAll')}</button>}</div>
          <ul className="cands">
            {list.map((d) => (
              <li key={d.id}>
                <label className="cand">
                  <input type="checkbox" checked={picked.includes(d.id)} onChange={() => pick(picked.includes(d.id) ? picked.filter((x) => x !== d.id) : [...picked, d.id])} />
                  <Cover doc={d} />
                  <span className="grow"><b>{d.title}</b><small>{d.author}</small></span>
                </label>
              </li>
            ))}
          </ul>
          <div className="row sticky">
            <button className="btn main grow" disabled={!picked.length} onClick={() => { void share(picked, settings.get().shareMine); onClose(); }}><Icon name="upload" size={19} />{picked.length === 1 ? t('shareOne') : picked.length ? t('shareN', { n: picked.length }) : t('addZero')}</button>
          </div>
        </>
      ) : <p className="hint">{t('shareNone', { s: s.name })}</p>}
    </Sheet>
  );
}

/** The books of the server, for everyone who uses it. */
export function Shared() {
  const t = useT();
  const s = useSettings(shelfServer);
  const { books, state, sending } = useStore(shelf, (x) => x);
  const online = useStore(status, (x) => x.state);
  const docs = useStore(library, (x) => x.docs);
  const importing = useStore(library, (x) => x.importing);
  const [q, setQ] = useState('');
  const look = useTheirView();
  // An older server does not keep it.
  const boss = useStore(status, (x) => !!x.info?.owner && x.info.library?.view !== undefined);
  // Another order, only for now and only for me.
  const [own, setSort] = useState<Sort | null>(null);
  const sort = (!boss && own) || look.sort;
  const lang = useSettings((x) => x.uiLang);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => void (status.get().state === 'online' ? loadShelf() : refreshServer()), []);
  const list = useMemo(() => {
    const as = books.map((b): DocMeta => ({ ...b, addedAt: b.added * 1000, position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: b.original }));
    return shelve(arrange(as, { ...NONE, q }, sort), look.group, sort);
  }, [books, q, sort, look.group, lang]);
  const byId = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
  if (!s) return <div className="scroll"><div className="page empty"><p>{t('shareOld')}</p><a className="btn main" href="#/">{t('library')}</a></div></div>;
  const off = online === 'offline';
  return (
    <div className="scroll">
      <div className="page">
        <header className="head">
          <h1 className="title">{t('library')}</h1>
          {!s.noUpload && <button className="btn main" disabled={off} onClick={() => setChoosing(true)}><Icon name="upload" size={19} />{t('shareBooks')}</button>}
        </header>
        <Tabs at="shared" />
        {sending && (
          <div className="batch" role="status">
            <Lyre size={26} live />
            <span>{sending.of > 1 ? t('sharingN', { n: sending.n, m: sending.of, t: sending.title }) : t('sharing', { t: sending.title })}</span>
            {sending.of > sending.n && <button className="btn small quiet" onClick={() => void stopSharing()}>{t('stop')}</button>}
          </div>
        )}
        {!sending && !off && <UploadNote s={s} waiting={docs.filter((d) => d.share === s.id && !d.waiting).length} />}
        {!sending && importing.length > 0 && <div className="batch" role="status"><Lyre size={26} live /><span>{t('importing', { n: importing[0].name })}</span></div>}
        {off ? (
          <div className="none"><p>{t('shelfOff', { s: s.name })}</p><button className="btn" onClick={() => void refreshServer()}>{t('retry')}</button></div>
        ) : state === 'failed' ? (
          <div className="none"><p>{t('shelfFailed', { s: s.name })}</p><button className="btn" onClick={() => void loadShelf(true)}>{t('retry')}</button></div>
        ) : state === 'ready' && !books.length ? (
          <div className="empty" style={{ paddingTop: '4vh' }}><h2 className="title">{t('shelfEmpty', { s: s.name })}</h2>{!s.noUpload && <p>{t('shelfEmptyBody')}</p>}</div>
        ) : (
          <>
            {books.length > 0 && <p className="hint about">{t('shelfHint')}</p>}
            {books.length > 1 && (
              <div className="filters">
                <div className="find"><Icon name="search" size={18} /><input className="field" type="search" placeholder={t('search')} aria-label={t('search')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
                {boss ? <ViewButton>{(close) => <TheirView s={s} onClose={close} />}</ViewButton> : <MenuButton className="btn quiet sort" label={`${t('sortBy')}: ${t(SORTS[sort])}`} items={(Object.keys(SORTS) as Sort[]).map((x) => ({ label: t(SORTS[x]), checked: x === sort, run: () => setSort(x) }))}>{t(SORTS[sort])}<Icon name="down" size={17} /></MenuButton>}
              </div>
            )}
            {!books.length && <span className="spin" />}
            <Shelves list={list} layout={look.layout}>{(d) => <Book b={byId.get(d.id)!} mine={mineOf(byId.get(d.id)!, docs, s.id)} />}</Shelves>
            {!list.length && q.trim() && <p>{t('noResults', { q: q.trim() })}</p>}
          </>
        )}
      </div>
      {choosing && <Choose onClose={() => setChoosing(false)} />}
    </div>
  );
}
