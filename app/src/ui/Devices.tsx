import { useEffect, useState } from 'react';
import { uiLang, useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { getDevices, knowDevice, newPairing, removeDevice, setOwner, ServerError } from '../lib/server';
import { activeServer, useSettings } from '../lib/settings';
import { refreshServer, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { LinkedDevice, ServerConfig } from '../lib/types';
import { Icon } from './icons';
import { Sheet } from './kit';

/** Links a second phone from this one and shows who can use the server. */
export function Devices({ server, onClose }: { server: ServerConfig; onClose: () => void }) {
  const t = useT();
  const [pair, setPair] = useState<{ code: string; link: string; svg: string } | null>(null);
  const [list, setList] = useState<LinkedDevice[]>([]);
  const [problem, setProblem] = useState('');
  // Among people who do not know each other, new ones are let in from the computer.
  const may = useStore(status, (s) => s.info?.manage !== false);
  const owner = useStore(status, (s) => !!s.info?.owner);
  // There, a person administers it.
  const people = useStore(status, (s) => s.info?.use === 'family');
  const failed = (e: unknown) => setProblem(t(`p_${e instanceof ServerError ? e.problem : 'failed'}`));
  const load = () => getDevices(server).then(setList);
  useEffect(() => {
    if (may) void newPairing(server).then(setPair).catch(failed);
    void load().catch(failed);
    // The new phone shows up by itself as soon as it links.
    const id = setInterval(() => void load().catch(() => {}), 3000);
    return () => clearInterval(id);
  }, [server.id]);

  const day = (s: number) => new Date(s * 1000).toLocaleDateString(uiLang(), { day: 'numeric', month: 'long' });
  return (
    <Sheet title={t(may ? 'linkOther' : 'devices')} onClose={onClose}>
      {problem ? <p className="alert err">{problem}</p> : !may ? <p className="hint">{t('useOnComputer')}</p> : (
        <div className="linkbox">
          {pair ? <img src={`data:image/svg+xml;utf8,${encodeURIComponent(pair.svg.includes('xmlns=') ? pair.svg : pair.svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'))}`} alt="" width={208} height={208} /> : <span className="spin" />}
          <output className="codefield">{pair?.code ?? '····-····'}</output>
          <p className="hint">{t('linkOtherHint')}</p>
          <button className="btn small" disabled={!pair} onClick={() => void navigator.clipboard?.writeText(pair!.link).then(() => toast(t('copied')))}><Icon name="link" size={18} />{t('copyLink')}</button>
        </div>
      )}
      {list.length > 0 && (
        <section style={{ marginTop: 24 }}>
          <h3 className="title" style={{ fontSize: 18, marginBottom: 6 }}>{t('devices')}</h3>
          <ul className="devs">
            {list.map((d) => (
              <li key={d.id} className="row wrap">
                <Icon name="phone" />
                <div className="grow"><b>{d.person ? `${d.person} · ${d.name}` : d.name || '—'}{d.owner && <em className="tag on">{t('ofOwner')}</em>}</b><p className="hint">{d.me ? t('thisDevice') : t('seen', { d: day(d.seen || d.created) })}</p></div>
                {!d.me && (d.may ?? (owner || !d.owner)) && <div className="row acts">
                  {owner && !people && <button className="btn small quiet" onClick={() => void setOwner(server, d.id, !d.owner).then(load).catch(failed)}>{t(d.owner ? 'dropOwner' : 'makeOwner')}</button>}
                  <button className="btn small quiet danger" onClick={() => void removeDevice(server, d.id).then(() => { toast(t('unlinked', { n: d.name })); return load(); }).catch(failed)}>{t('unlink')}</button>
                </div>}
              </li>
            ))}
          </ul>
          {owner && people && <p className="hint" style={{ marginTop: 8 }}>{t('adminsInFamily')}</p>}
        </section>
      )}
    </Sheet>
  );
}

/** Whoever is linked can invite others, so its administrator is told of each new device. */
export function Arrivals() {
  const t = useT();
  const s = useSettings(activeServer);
  const list = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info?.arrivals : undefined));
  // Another question, like who I am, goes first.
  const asked = useStore(status, (x) => x.info?.use === 'family' && !x.info.family?.me);
  const [gone, setGone] = useState<string[]>([]);
  const d = list?.find((x) => !gone.includes(x.id));
  if (!s || !d || asked) return null;
  const done = (job: Promise<unknown>) => {
    setGone((g) => [...g, d.id]);
    void job.then(refreshServer).catch((e) => {
      setGone((g) => g.filter((x) => x !== d.id));
      toast(t(`p_${e instanceof ServerError ? e.problem : 'failed'}`), 'error');
    });
  };
  const when = new Date(d.created * 1000).toLocaleString(uiLang(), { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  return (
    <Sheet key={d.id} calm title={t('arrived')} onClose={() => setGone((g) => [...g, d.id])}>
      <div className="row"><Icon name="phone" size={24} /><div className="grow"><b>{d.name}</b><p className="hint">{t(d.by ? 'arrivedBy' : 'arrivedHere', { s: s.name, p: d.by, d: when })}</p></div></div>
      <p className="hint">{t('arrivedHint')}</p>
      <button className="btn main" onClick={() => done(knowDevice(s, d.id))}>{t('arrivedKnown')}</button>
      <button className="btn danger" onClick={() => done(removeDevice(s, d.id).then(() => toast(t('unlinked', { n: d.name }))))}>{t('arrivedOut')}</button>
    </Sheet>
  );
}
