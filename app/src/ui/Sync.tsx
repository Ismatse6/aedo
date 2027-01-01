import { useEffect, useState } from 'react';
import { uiLang, useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { ServerError, type SyncInfo } from '../lib/server';
import { activeServer, useSettings } from '../lib/settings';
import { status } from '../lib/speech';
import { useStore } from '../lib/store';
import { accept, askSync, syncing, turnOff, turnOn, whose } from '../lib/sync';
import type { ServerConfig, ServerInfo } from '../lib/types';
import { Icon } from './icons';
import { Sheet, Switch } from './kit';

/** In Settings: carrying what is read from one device of the person to another. */
export function Syncing({ s, info }: { s: ServerConfig; info: ServerInfo }) {
  const t = useT();
  const { busy, at, problem, over } = useStore(syncing, (x) => x);
  const [now, setNow] = useState<SyncInfo | null>(null);
  const [asking, setAsking] = useState(false);
  const [was, setWas] = useState<string>();
  const [working, setWorking] = useState(false);
  const state = s.sync ? (info.sync?.state ?? 'off') : 'off';
  useEffect(() => {
    let live = true;
    void askSync(s).then((x) => live && setNow(x), () => {});
    return () => void (live = false);
  }, [s.id, state, info.changes]);
  const oops = (e: unknown) => toast(e instanceof ServerError && e.detail ? e.detail : t('p_unreachable'), 'error');
  // Which ones there are may have changed since this was opened.
  const ask = () => Promise.all([askSync(s).then(setNow, () => {}), whose(s).then(setWas, () => {})]).then(() => setAsking(true));
  const set = async (join?: string) => {
    setAsking(false);
    setWorking(true);
    await turnOn(s, join).then(setNow, oops);
    setWorking(false);
  };
  const names = (l: { name: string }[]) => l.map((d) => d.name || '—').join(', ');
  const others = now?.groups ?? [];
  return (
    <>
      <section className="set">
        <p className="hint">{t('syncHint', { s: s.name })}</p>
        <Switch label={t('syncHere')} checked={state !== 'off'} onChange={(on) => !working && (on ? void ask() : void turnOff(s).catch(oops))} />
        {state === 'waiting' && (
          <div className="card claim">
            <b>{t('syncWait')}</b>
            <p className="hint">{info.use === 'family' ? t('syncWaitFamily', { p: s.me?.name ?? '' }) : t('syncWaitHint')}</p>
          </div>
        )}
        {state === 'on' && (
          <p className="hint" role="status">
            {busy ? t('syncNow') : problem ? t('syncLate') : at ? t('syncAt', { h: new Date(at).toLocaleTimeString(uiLang(), { hour: 'numeric', minute: '2-digit' }) }) : ''}
          </p>
        )}
        {state === 'on' && over.map((d) => <p key={d} className="err">{t('syncOver', { d })}</p>)}
      </section>
      {state === 'on' && !!info.sync?.asks?.length && (
        <section>
          <h3>{t('syncNew')}</h3>
          <ul className="devs">
            {info.sync.asks.map((d) => (
              <li key={d.device} className="row wrap">
                <Icon name="phone" /><b className="grow">{d.name || '—'}</b>
                <span className="row" style={{ marginLeft: 'auto' }}>
                  <button className="btn small" onClick={() => void accept(s, d.device, false).catch(oops)}>{t('syncNo')}</button>
                  <button className="btn small main" onClick={() => void accept(s, d.device, true).catch(oops)}>{t('syncYes')}</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {state === 'on' && !!now?.devices.length && (
        <section>
          <h3>{t('syncWith')}</h3>
          <ul className="devs">
            {now.devices.map((d) => <li key={d.device} className="row"><Icon name="phone" /><div className="grow"><b>{d.name || '—'}</b>{d.me && <p className="hint">{t('thisDevice')}</p>}</div></li>)}
          </ul>
        </section>
      )}
      {state !== 'off' && <p className="hint">{t('syncOffHint', { s: s.name })}</p>}
      {asking && (
        <Sheet title={t('syncAsk')} onClose={() => setAsking(false)} calm>
          <p>{t('syncAskBody', { s: s.name })}</p>
          {was && <p className="err">{t('syncWas', { p: was })}</p>}
          {others.length ? (
            <>
              <h3>{t('syncWhich')}</h3>
              <p className="hint">{t('syncWhichHint')}</p>
              <div className="choices">
                {others.map((g) => <button key={g.id} className="choice" onClick={() => void set(g.id)}><Icon name="phone" /><b>{names(g.devices)}</b></button>)}
                <button className="choice" onClick={() => void set()}><Icon name="plus" /><b>{t('syncFirst')}</b></button>
              </div>
            </>
          ) : (
            <div className="row end">
              <button className="btn quiet" onClick={() => setAsking(false)}>{t('cancel')}</button>
              <button className="btn main" onClick={() => void set()}>{t('syncStart')}</button>
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}

/** A new device says it is of whoever uses this one. */
export function SyncAsk() {
  const t = useT();
  const s = useSettings(activeServer);
  const asks = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info?.sync?.asks : undefined));
  const [gone, setGone] = useState<string[]>([]);
  const d = s?.sync && asks?.find((x) => !gone.includes(x.device));
  if (!s || !d) return null;
  const say = (yes: boolean) => {
    setGone((g) => [...g, d.device]);
    void accept(s, d.device, yes).catch((e) => {
      setGone((g) => g.filter((x) => x !== d.device));
      toast(e instanceof ServerError && e.detail ? e.detail : t('p_unreachable'), 'error');
    });
  };
  return (
    <Sheet key={d.device} calm title={t('syncNew')} onClose={() => setGone((g) => [...g, d.device])}>
      <div className="row"><Icon name="phone" size={24} /><b>{d.name || '—'}</b></div>
      <p className="hint">{t('syncNewHint', { d: d.name })}</p>
      <button className="btn main" onClick={() => say(true)}>{t('syncYes')}</button>
      <button className="btn" onClick={() => say(false)}>{t('syncNo')}</button>
    </Sheet>
  );
}
