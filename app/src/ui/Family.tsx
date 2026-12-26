import { useEffect, useState, type ReactNode } from 'react';
import { again, appoint, beSomeone, edit, expel, family, familyServer, fresh, inFamily, invite, loadFamily, recognise, say, setNoteOpen, setShow, setShown, showNow, use, useLater } from '../lib/family';
import { t as tr, uiLang, useT, type Key } from '../lib/i18n';
import { library, toast } from '../lib/library';
import { patchDoc } from '../lib/player';
import { getProfile, ServerError } from '../lib/server';
import { activeServer, useSettings } from '../lib/settings';
import { isPrivate, mineOf, shelf, take } from '../lib/shared';
import { refreshServer, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { DocMeta, Person, Profile, Relative, ServerConfig, ShownBook, Use } from '../lib/types';
import { Generated, TheirCover } from './Cover';
import { Icon } from './icons';
import { IconButton, MenuButton, Segmented, Sheet, Switch } from './kit';
import { go } from './router';

const COLORS = 8;

export function Avatar({ id, name, color, big }: { id?: string; name: string; color?: number; big?: boolean }) {
  const known = useStore(family, (s) => s.people.find((p) => p.id === id)?.color);
  return <span className={big ? 'avatar big' : 'avatar'} data-c={color ?? known ?? 0} aria-hidden="true">{[...name.trim()][0]?.toUpperCase() ?? '?'}</span>;
}

/** Name and colour, of oneself or of someone else. */
function Card({ start, label, action, onDone }: { start?: Person; label: string; action: string; onDone: (name: string, color?: number) => Promise<void> }) {
  const t = useT();
  const [name, setName] = useState(start?.name ?? '');
  const [color, setColor] = useState<number | undefined>(start?.color);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="person"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        void onDone(name.trim(), color).finally(() => setBusy(false));
      }}
    >
      <label className="label">{label}<input className="field" required maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="dyes" role="radiogroup" aria-label={t('color')}>
        {Array.from({ length: COLORS }, (_, i) => <button key={i} type="button" role="radio" aria-checked={color === i} aria-label={`${t('color')} ${i + 1}`} className="avatar" data-c={i} onClick={() => setColor(i)}>{color === i && <Icon name="check" size={18} />}</button>)}
      </div>
      <button className="btn main" disabled={busy || !name.trim()}>{action}</button>
    </form>
  );
}

const onDevices = (p: Relative, t: typeof tr) => (p.devices > 1 ? t('onDevices', { n: p.devices }) : t(p.devices ? 'onDevice' : 'noDevice'));

/** Says who uses this device. */
function Who({ s, onDone }: { s: ServerConfig; onDone?: () => void }) {
  const t = useT();
  const people = useStore(family, (x) => x.people);
  const state = useStore(family, (x) => x.state);
  const hands = useStore(status, (x) => !!x.info?.family?.hands);
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadFamily(true), [s.id]);
  const be = async (who: Parameters<typeof beSomeone>[1]) => {
    setBusy(true);
    try {
      await beSomeone(s, who);
      // Before the question goes away: later, the person could already be somewhere else.
      go('/family');
      await again();
      onDone?.();
    } catch (e) {
      say(e, t);
    } finally {
      setBusy(false);
    }
  };
  if (state === 'failed') return <Off s={s} />;
  if (state !== 'ready') return <span className="spin" />;
  return (
    <>
      <p className="hint">{t('whoHint')}</p>
      {!s.me && hands && <p className="note-in">{t('willRun', { s: s.name })}</p>}
      {s.me && people.find((p) => p.id === s.me!.id)?.admin && s.me.sure !== false && <p className="note-in">{t('leavesRun', { s: s.name })}</p>}
      {people.length > 0 && (
        <div className="choices">
          {people.map((p) => <button key={p.id} className="choice" disabled={busy} onClick={() => void be(p.id)}><Avatar name={p.name} color={p.color} /><span><b>{p.name}</b><small>{onDevices(p, t)}</small></span></button>)}
          {!other && <button className="choice" disabled={busy} onClick={() => setOther(true)}><Icon name="plus" /><b>{t('imNew')}</b></button>}
        </div>
      )}
      {(other || !people.length) && <Card label={t('yourName')} action={t('itsMe')} onDone={(name, color) => be({ name, color })} />}
    </>
  );
}

const USES: Use[] = ['personal', 'family', 'anonymous'];

function Uses({ s, now, onDone }: { s: ServerConfig; now?: Use; onDone?: () => void }) {
  const t = useT();
  const [ask, setAsk] = useState<Use | null>(null);
  const [busy, setBusy] = useState(false);
  const set = async (how: Use) => {
    setAsk(null);
    setBusy(true);
    try {
      await use(s, how);
      onDone?.();
    } catch (e) {
      say(e, t);
    } finally {
      setBusy(false);
    }
  };
  const anonymous = ask === 'anonymous';
  return (
    <>
      <div className="choices" role="radiogroup" aria-label={t('whoUses', { s: s.name })}>
        {USES.map((u) => (
          <button key={u} role="radio" aria-checked={u === now} disabled={busy} className="choice" onClick={() => (u === now ? onDone?.() : u === 'anonymous' || now === 'family' ? setAsk(u) : void set(u))}>
            <Icon name={u === 'personal' ? 'phone' : u === 'family' ? 'family' : 'globe'} />
            <span><b>{t(`u_${u}`)}</b><small>{t(`u_${u}Hint`)}</small></span>
            {u === now && <Icon name="check" className="end" />}
          </button>
        ))}
      </div>
      {ask && (
        <Sheet title={t(anonymous ? 'u_anonymousAsk' : 'u_leaveAsk')} onClose={() => setAsk(null)}>
          <p>{t(anonymous ? 'u_anonymousBody' : 'u_leaveBody', { s: s.name })}</p>
          <div className="row end">
            <button className="btn quiet" onClick={() => setAsk(null)}>{t('cancel')}</button>
            <button className="btn main" onClick={() => void set(ask)}>{t('u_change')}</button>
          </div>
        </Sheet>
      )}
    </>
  );
}

/** In Settings: whether it is for oneself, for a family or for people who do not know each other. Its administrator decides. */
export function UsePicker() {
  const t = useT();
  const s = useSettings(activeServer);
  const info = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info : undefined));
  const people = useStore(family, (x) => x.people);
  if (!s || !info?.use) return null;
  const run = people.filter((p) => p.admin).map((p) => p.name);
  const names = [run.slice(0, -1).join(', '), run.at(-1)].filter(Boolean).join(t('andLast'));
  return (
    <section className="set">
      {info.owner ? <Uses s={s} now={info.use} /> : <div className="card"><b>{t(`u_${info.use}`)}</b><p className="hint">{t(`u_${info.use}Hint`)}</p></div>}
      {info.owner ? names && <p className="hint">{t('runBy', { p: names })}</p> : <p className="hint">{names ? t('theyRun', { p: names }) : t('ownerDecides')}</p>}
    </section>
  );
}

/**
 * What a server needs to know, whether it has just been linked or updated: its administrator says who uses it, once,
 * and in a family every device says whose it is. That one cannot be put off, but it shows nothing of anyone.
 */
export function AskWho({ reading }: { reading?: boolean }) {
  const t = useT();
  const s = useSettings(activeServer);
  const info = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info : undefined));
  const isFresh = useStore(fresh, (x) => !!s && x.id === s.id);
  const done = () => fresh.set({ id: '' });
  if (!s || !info?.use) return null;
  // Once they have said it, what they want to show. It does not interrupt whoever is reading.
  if (info.use === 'family' && s.me && info.family?.me) return s.show || reading ? null : <AskShow s={s} />;
  if (info.use === 'family') return info.family?.me ? null : <Sheet key="who" title={t('whoAreYou')} must calm onClose={() => {}}><Who s={s} onDone={done} /></Sheet>;
  if (info.chosen || !info.owner || (s.useLater && !isFresh)) return null;
  return (
    <Sheet key="use" title={t('whoUsesAsk', { s: s.name })} onClose={() => { useLater(s); done(); }} calm>
      <Uses s={s} onDone={done} />
      <p className="hint">{t('whoUsesHint')}</p>
    </Sheet>
  );
}

/** Nothing is shown unless the person wants, and for that they have to know that they can. */
function AskShow({ s }: { s: ServerConfig }) {
  const t = useT();
  const set = (show: NonNullable<ServerConfig['show']>) => void setShown(s, show).catch((e) => say(e, t));
  return (
    <Sheet key="show" title={t('showAsk')} onClose={() => set({})} calm>
      <p className="hint">{t('showAskHint')}</p>
      <div className="choices">
        <button className="choice" onClick={() => set({ reading: true, books: true })}><Icon name="library" size={24} /><span><b>{t('showBoth')}</b><small>{t('showBothHint')}</small></span></button>
        <button className="choice" onClick={() => set({ reading: true })}><Icon name="play" size={24} /><span><b>{t('showOnlyReading')}</b><small>{t('showOnlyReadingHint')}</small></span></button>
        <button className="choice" onClick={() => set({})}><Icon name="eyeOff" size={24} /><span><b>{t('showNothing')}</b><small>{t('showNothingHint')}</small></span></button>
      </div>
      <p className="hint">{t('showAskLater')}</p>
    </Sheet>
  );
}

const showsText = (p: Relative): Key => (p.shows.length > 1 ? 'shows_both' : p.shows.length ? `shows_${p.shows[0]}` : 'showsNothing');

function Off({ s }: { s: ServerConfig }) {
  const t = useT();
  return <div className="none"><p>{t('familyOff', { s: s.name })}</p><button className="btn" onClick={() => void refreshServer().then(() => loadFamily(true))}>{t('retry')}</button></div>;
}

/** Someone new says they are one of us. Their books are not theirs to see until it is known. */
function Claims({ s }: { s: ServerConfig }) {
  const t = useT();
  const asks = useStore(family, (x) => x.asks);
  const people = useStore(family, (x) => x.people);
  const say_ = (device: string, yes: boolean) => void recognise(s, device, yes).catch((e) => say(e, t));
  return asks.map((a) => {
    const mine = a.person === s.me?.id;
    const p = people.find((x) => x.id === a.person)?.name ?? '';
    return (
      <section key={a.device} className="card claim">
        <b>{mine ? t('claimMine', { d: a.name }) : t('claimOther', { d: a.name, p })}</b>
        <p className="hint">{mine ? t('claimHint') : t('claimOtherHint', { p })}</p>
        <div className="row wrap">
          <button className="btn small main" onClick={() => say_(a.device, true)}>{mine ? t('claimYes') : t('claimYesOther', { p })}</button>
          <button className="btn small" onClick={() => say_(a.device, false)}>{t('claimNo')}</button>
        </div>
      </section>
    );
  });
}

const Frame = ({ children }: { children: ReactNode }) => <div className="scroll"><div className="page slim">{children}</div></div>;

export function FamilyScreen() {
  const t = useT();
  const s = useSettings(familyServer);
  const { people, state } = useStore(family, (x) => x);
  const online = useStore(status, (x) => x.state);
  const [adding, setAdding] = useState(false);
  const [other, setOther] = useState(false);
  useEffect(() => void loadFamily(true), [s?.id]);
  if (!s) return null;
  const head = (
    <header className="head">
      <h1 className="title">{t('family')}</h1>
      {s.me && online === 'online' && <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={19} />{t('addPerson')}</button>}
    </header>
  );
  if (online === 'offline' || state === 'failed') return <Frame>{head}<Off s={s} /></Frame>;
  // AskWho is on top.
  if (!s.me) return <Frame>{head}</Frame>;
  const list = [...people].sort((a, b) => Number(b.id === s.me!.id) - Number(a.id === s.me!.id));
  return (
    <Frame>
      {head}
      {s.me.sure === false && <section className="card claim"><b>{t('unsure', { p: s.me.name })}</b><p className="hint">{t('unsureHint', { p: s.me.name })}</p></section>}
      <Claims s={s} />
      <ul className="kin">
        {list.map((p) => (
          <li key={p.id}>
            <a href={`#/family/${p.id}`} className="choice">
              <Avatar name={p.name} color={p.color} />
              <span><b>{p.name}{p.id === s.me!.id && <em className="tag on">{t('you')}</em>}{p.admin && <em className="tag off">{t('ofOwner')}</em>}</b><small>{p.id !== s.me!.id && !p.devices ? t('noDevice') : t(showsText(p))}</small></span>
              <Icon name="right" className="end" />
            </a>
          </li>
        ))}
      </ul>
      {!list.length && <span className="spin" />}
      <section className="sec">
        <h2 className="title">{t('whatYouShow')}</h2>
        <p className="hint">{t('whatYouShowHint')}</p>
        <Switch label={t('showReading')} hint={t('showReadingHint')} checked={!!s.show?.reading} onChange={(on) => void setShow(s, 'reading', on)} />
        <Switch label={t('showBooks')} hint={t('showBooksHint')} checked={!!s.show?.books} onChange={(on) => void setShow(s, 'books', on)} />
        <div className="row wrap" style={{ marginTop: 14 }}>
          <a className="btn" href={`#/family/${s.me.id}`}>{t('asSeen')}</a>
          <button className="btn quiet" onClick={() => setOther(true)}>{t('notMe')}</button>
        </div>
      </section>
      <section className="sec">
        <h2 className="title">{t('noteDefault')}</h2>
        <p className="hint">{t('noteDefaultHint')}</p>
        <Segmented label={t('noteDefault')} value={s.noteOpen ? 'all' : 'me'} onChange={(v) => setNoteOpen(s, v === 'all')} options={[{ value: 'me', label: t('seeMe') }, { value: 'all', label: t('theFamily') }]} />
      </section>
      {adding && (
        <Sheet title={t('addPerson')} onClose={() => setAdding(false)}>
          <p className="hint">{t('addPersonHint')}</p>
          <Card label={t('theirName')} action={t('create')} onDone={(name, color) => invite(s, name, color).then(() => setAdding(false)).catch((e) => say(e, t))} />
        </Sheet>
      )}
      {other && <Sheet title={t('whoAreYou')} calm onClose={() => setOther(false)}><Who s={s} onDone={() => setOther(false)} /></Sheet>}
    </Frame>
  );
}

const day = (at: number, t: typeof tr) => {
  const start = new Date().setHours(0, 0, 0, 0);
  return at >= start ? t('today') : at >= start - 86400000 ? t('yesterday') : new Date(at).toLocaleDateString(uiLang(), { day: 'numeric', month: 'long' });
};

/** A book that someone shows. It opens when it is also on the server, or in my library. */
function Shown({ b, s, line }: { b: ShownBook; s: ServerConfig; line?: string }) {
  const t = useT();
  const books = useStore(shelf, (x) => x.books);
  const docs = useStore(library, (x) => x.docs);
  const there = books.find((x) => x.id === b.book);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      go(`/read/${await take(there!)}`);
    } catch (e) {
      toast(t('takeFailed', { t: b.title, d: e instanceof ServerError ? e.detail : '' }), 'error');
    } finally {
      setBusy(false);
    }
  };
  const inside = (
    <>
      {there ? <TheirCover book={there} mine={undefined} /> : <div className="cover"><Generated title={b.title} author={b.author} /></div>}
      <span className="foot">
        <b>{b.title}</b>
        {b.author && <small>{b.author}</small>}
        {line && <small>{line}</small>}
        {b.progress !== undefined && <span className="meter"><i style={{ width: `${b.progress}%` }} /></span>}
        {(b.done || b.favorite) && <small className="marks">{b.favorite && <><Icon name="starOn" size={14} />{t('isFavorite')}</>}{b.done && <><Icon name="check" size={14} />{t('finishedLabel')}</>}</small>}
        {!there && <small>{t('notOnServer', { s: s.name })}</small>}
      </span>
    </>
  );
  return <li>{there ? <button className="shown" disabled={busy} title={mineOf(there, docs, s.id) ? t('inMine') : undefined} aria-label={t('openDoc', { t: b.title })} onClick={() => void open()}>{inside}</button> : <div className="shown">{inside}</div>}</li>;
}

export function ProfileScreen({ id }: { id: string }) {
  const t = useT();
  const s = useSettings(inFamily);
  const online = useStore(status, (x) => x.state);
  const mine = s?.me?.id === id;
  const changes = useStore(status, (x) => x.info?.changes);
  const [p, setP] = useState<Profile | null>(null);
  const [bad, setBad] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dropping, setDropping] = useState(false);
  const people = useStore(family, (x) => x.people);
  const boss = useStore(status, (x) => !!x.info?.owner);
  const [naming, setNaming] = useState(false);
  useEffect(() => {
    if (!s || online !== 'online') return;
    let live = true;
    void getProfile(s, id).then((x) => live && (setP(x), setBad(false)), () => live && setBad(true));
    return () => void (live = false);
  }, [id, s?.id, online, changes, people]);
  const back = <IconButton icon="back" label={t('back')} onClick={() => go('/family')} style={{ marginInlineStart: -10 }} />;
  if (!s) return <FamilyScreen />;
  if (!p) return <Frame>{back}{online === 'offline' || bad ? <Off s={s} /> : <span className="spin" />}</Frame>;
  const nothing = !p.reading?.length && !p.books?.length && !p.notes.length;
  // An older server does not say who administers it, nor lets them do this.
  const may = mine || !p.devices || (boss && p.admin !== undefined);
  const items = [
    ...(may ? [{ label: t('editPerson'), icon: 'pencil', run: () => setEditing(true) }] : []),
    // A server from before gives this to a device, and nobody takes it from themselves.
    ...(boss && !mine && p.admin !== undefined ? [{ label: t(p.admin ? 'dropOwner' : 'makeAdmin'), icon: 'server', run: () => (p.admin ? void appoint(s, id, false).then(() => toast(t('unmadeAdmin', { p: p.name, s: s.name }))).catch((e) => say(e, t)) : setNaming(true)) }] : []),
    ...(may && !p.admin ? [{ label: t('dropPerson'), icon: 'trash', danger: true, run: () => setDropping(true) }] : []),
  ];
  return (
    <Frame>
      {back}
      <header className="whose">
        <Avatar name={p.name} color={p.color} big />
        <div className="grow"><h1 className="title">{p.name}</h1>{p.admin && <p><em className="tag off flush">{t('ofOwner')}</em></p>}<p className="hint">{t(showsText(p))}</p></div>
        {items.length > 0 && <MenuButton label={t('more')} items={items}><Icon name="more" /></MenuButton>}
      </header>
      {nothing && !p.shows.length && <p style={{ marginTop: 24 }}>{mine ? t('nothingShownYou') : t('nothingShown', { p: p.name })}</p>}
      {/* Otherwise nobody knows whether it is a fault or what they have chosen. */}
      {!mine && !!p.devices && !p.shows.includes('reading') && !(nothing && !p.shows.length) && <p className="hint" style={{ marginTop: 24 }}>{t('notReadingShown', { p: p.name })}</p>}
      {p.shows.includes('reading') && !p.reading?.length && <section className="sec"><h2 className="title">{t('readsNow')}</h2><p className="hint">{t(mine ? 'noReadingYou' : 'noReading')}</p></section>}
      {!!p.reading?.length && (
        <section className="sec"><h2 className="title">{t('readsNow')}</h2>
          <ul className="shelfs">{p.reading.map((b, i) => <Shown key={i} b={b} s={s} line={[t('percent', { n: b.progress ?? 0 }), b.at ? day(b.at, t) : ''].filter(Boolean).join(' · ')} />)}</ul>
        </section>
      )}
      {!!p.books?.length && (
        <section className="sec"><h2 className="title">{t('theirBooks')} <small className="hint">{p.books.length}</small></h2>
          <ul className="shelfs">{p.books.map((b, i) => <Shown key={i} b={b} s={s} />)}</ul>
        </section>
      )}
      {p.notes.length > 0 && (
        <section className="sec"><h2 className="title">{t('theirNotes')}</h2>
          {p.notes.map((g) => (
            <div key={g.book ?? g.title} className="facet" style={{ marginTop: 14 }}>
              <h3>{g.title}</h3>
              <ul className="slips">{g.notes.map((n) => <li key={n.id} className={mine ? 'slip' : 'slip theirs'}><div className="what">{n.quote && <q>{n.quote}</q>}<span className="written">{n.text}</span></div></li>)}</ul>
            </div>
          ))}
        </section>
      )}
      {editing && <Sheet title={t('editPerson')} onClose={() => setEditing(false)}><Card start={p} label={t(mine ? 'yourName' : 'theirName')} action={t('save')} onDone={(name, color) => edit(s, { id, name, color: color ?? p.color }).then(() => setEditing(false)).catch((e) => say(e, t))} /></Sheet>}
      {naming && (
        <Sheet title={t('makeAdminAsk', { p: p.name, s: s.name })} onClose={() => setNaming(false)}>
          <p>{t('makeAdminBody')}</p>
          <div className="row end">
            <button className="btn quiet" onClick={() => setNaming(false)}>{t('cancel')}</button>
            <button className="btn main" onClick={() => { setNaming(false); void appoint(s, id, true).then(() => toast(t('madeAdmin', { p: p.name, s: s.name }))).catch((e) => say(e, t)); }}>{t('makeAdmin')}</button>
          </div>
        </Sheet>
      )}
      {dropping && (
        <Sheet title={t('dropAsk', { p: p.name })} onClose={() => setDropping(false)}>
          <p>{t(p.devices && !mine ? 'dropBodyOther' : 'dropBody')}</p>
          <div className="row end">
            <button className="btn quiet" onClick={() => setDropping(false)}>{t('cancel')}</button>
            <button className="btn main" onClick={() => void expel(s, id, () => go('/family')).catch((e) => say(e, t))}>{t('dropPerson')}</button>
          </div>
        </Sheet>
      )}
    </Frame>
  );
}

/** In the menu of a book, while this device shows them. */
export function hideItems(d: DocMeta, t: typeof tr) {
  const s = inFamily();
  // Those that only I see are not shown anyway.
  if (d.form !== 'book' || !s || isPrivate(d) || !(d.hidden || s.show?.reading || s.show?.books)) return [];
  return [{
    label: t(d.hidden ? 'unhideBook' : 'hideBook'),
    icon: d.hidden ? 'family' : 'eyeOff',
    run: () => void patchDoc(d.id, { hidden: d.hidden ? undefined : true }).then(() => { showNow(); toast(t(d.hidden ? 'unhiddenBook' : 'hiddenBook', { t: d.title })); }),
  }];
}
