import { useEffect, useMemo, useRef, useState } from 'react';
import { forget, hunt, lookInFiles, lookInPhone, type Candidate } from '../lib/finder';
import { NONE, setFilter } from '../lib/filters';
import { bytes, useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { isNative } from '../lib/native';
import { useStore } from '../lib/store';
import { addChosen } from '../lib/waiting';
import { Generated } from './Cover';
import { Icon, Lyre } from './icons';
import { IconButton } from './kit';
import { go } from './router';
import { AlsoShare } from './Shared';

function Row({ c, on, flip }: { c: Candidate; on: boolean; flip: () => void }) {
  const t = useT();
  return (
    <li>
      <label className="cand">
        <input type="checkbox" checked={on} onChange={flip} />
        <span className="cover">{c.picture ? <img src={c.picture} alt="" /> : <Generated title={c.card.title} author={c.card.author} />}</span>
        <span className="grow">
          <b>{c.card.title}</b>
          <small>{[c.scan && t('isScan'), c.card.author, c.card.year, c.card.pages && t('pages', { n: c.card.pages })].filter(Boolean).join(' · ') || bytes(c.size)}</small>
          <small className="path">{c.folder ? `${c.folder}/${c.name}` : c.name}</small>
        </span>
      </label>
    </li>
  );
}

function Group({ title, list, chosen }: { title: string; list: Candidate[]; chosen: Set<string> }) {
  const t = useT();
  if (!list.length) return null;
  const all = list.every((c) => chosen.has(c.id));
  const set = (change: (s: Set<string>) => void) => hunt.set((h) => {
    const next = new Set(h.chosen);
    change(next);
    return { chosen: next };
  });
  return (
    <section className="sec" style={{ marginTop: 26 }}>
      <div className="row"><h2 className="title grow">{title} <small className="hint">{list.length}</small></h2>
        <button className="btn small quiet" onClick={() => set((s) => list.forEach((c) => (all ? s.delete(c.id) : s.add(c.id))))}>{t(all ? 'selectNone' : 'selectAll')}</button></div>
      <ul className="cands">{list.map((c) => <Row key={c.id} c={c} on={chosen.has(c.id)} flip={() => set((s) => (s.has(c.id) ? s.delete(c.id) : s.add(c.id)))} />)}</ul>
    </section>
  );
}

/** Finds the books that are already on the device and lets the person choose which ones to add. */
export function Finder() {
  const t = useT();
  const h = useStore(hunt, (s) => s);
  const [needs, setNeeds] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isNative) return;
    const look = (ask: boolean) => lookInPhone(ask).then((ok) => setNeeds(!ok)).catch(() => setNeeds(true));
    if (hunt.get().state === 'idle') void look(false);
    // Back from Android's settings, perhaps with the permission.
    const again = () => document.visibilityState === 'visible' && hunt.get().state === 'idle' && void look(false);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  const [books, others] = useMemo(() => {
    const l = [...h.list].sort((a, b) => a.card.title.localeCompare(b.card.title, undefined, { numeric: true }));
    return [l.filter((c) => c.card.form === 'book'), l.filter((c) => c.card.form !== 'book')];
  }, [h.list]);
  const n = h.chosen.size;
  const add = () => {
    const list = h.list.filter((c) => h.chosen.has(c.id));
    forget();
    // They would stay hidden behind a filter left on.
    setFilter(NONE);
    go('/');
    void addChosen(list).then((n) => toast(n === 1 ? t('imported', { t: list[0].card.title }) : t('addedN', { n })), () => toast(t('err_storage', { n: list[0].card.title }), 'error'));
  };
  const input = (
    <input
      ref={(e) => { pick.current = e; e?.setAttribute('webkitdirectory', ''); }}
      type="file" hidden multiple aria-label={t('chooseFolder')}
      onChange={(e) => { const l = Array.from(e.target.files ?? []); e.target.value = ''; if (l.length) void lookInFiles(l); }}
    />
  );
  return (
    <>
      <div className="scroll">
        <div className="page slim">
          <header className="head">
            <IconButton icon="back" label={t('back')} onClick={() => { forget(); go('/'); }} />
            <h1 className="title" style={{ fontSize: 24, flex: 1 }}>{t(isNative ? 'findBooks' : 'lookFolder')}</h1>
          </header>
          {input}
          {h.state === 'idle' && (isNative ? needs && (
            <div className="empty" style={{ paddingTop: '6vh' }}>
              <Icon name="folder" size={54} />
              <p>{t('allowFilesBody')}</p>
              <button className="btn main" onClick={() => void lookInPhone(true).then((ok) => setNeeds(!ok))}>{t('allowFiles')}</button>
            </div>
          ) : (
            <div className="empty" style={{ paddingTop: '6vh' }}>
              <Icon name="folder" size={54} />
              <p>{t('chooseFolderBody')}</p>
              <button className="btn main" onClick={() => pick.current?.click()}>{t('chooseFolder')}</button>
            </div>
          ))}
          {h.state === 'looking' && h.total > 0 && (
            <div className="batch" role="status">
              <Lyre size={26} live />
              <span>{t('lookingN', { n: Math.min(h.done + 1, h.total), m: h.total })}</span>
              <div className="meter"><i style={{ width: `${(h.done / h.total) * 100}%` }} /></div>
            </div>
          )}
          {h.state !== 'idle' && (h.owned > 0 || h.bad > 0) && <p className="hint">{[h.owned > 0 && t('ownedN', { n: h.owned }), h.bad > 0 && t('unreadable', { n: h.bad })].filter(Boolean).join(' · ')}</p>}
          {h.state === 'done' && !h.list.length && (
            <div className="empty" style={{ paddingTop: '6vh' }}>
              <p>{t('nothingFound')}</p>
              {!isNative && <button className="btn" onClick={() => pick.current?.click()}>{t('lookAgain')}</button>}
            </div>
          )}
          <Group title={t('foundBooks')} list={books} chosen={h.chosen} />
          <Group title={t('foundOthers')} list={others} chosen={h.chosen} />
        </div>
      </div>
      {h.list.length > 0 && (
        <div className="actbar"><AlsoShare /><button className="btn main" disabled={!n} onClick={add}>{n === 1 ? t('addOne') : n ? t('addN', { n }) : t('addZero')}</button></div>
      )}
    </>
  );
}
