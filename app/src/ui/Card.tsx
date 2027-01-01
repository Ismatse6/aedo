import { useEffect, useRef, useState } from 'react';
import { capital, duration, memory, rough, useT, type Key } from '../lib/i18n';
import { toast } from '../lib/library';
import { wayOf, type Forecast } from '../lib/plan';
import { engineAction, getCard, pauseJobs, ServerError, type Card as Now, type CardJob } from '../lib/server';
import { refreshServer, runs } from '../lib/speech';
import type { How, ServerConfig, ServerInfo } from '../lib/types';
import { Icon } from './icons';
import { Switch } from './kit';

/**
 * What a job would take, before ordering it: the memory, the time, and what can be done when it does not fit.
 * `units`: how much there is to do. `more`: seconds of something else that has to be done before.
 */
export function Estimate({ f, units, more = 0, whole, choose }: { f: Forecast; units: number; more?: number; /** It is done little by little, and the time is that of all of it. */ whole?: boolean; choose?: (how: How) => void }) {
  const t = useT();
  const { plan: p, how } = f;
  const way = wayOf(p, how);
  const free = Math.max(0, p.total_mb - p.used_mb);
  const card = p.total_mb > 0 && way.mb > 0;
  const time = (h?: How) => rough(f.time(units, h) + more, t);
  return (
    <div className="plan">
      {card && (p.fits || choose || p.why === 'others') && <p>{t(p.loaded ? 'planLoaded' : p.fits ? 'planFits' : p.why === 'others' ? 'planOthers' : 'planVoice', { m: p.ways[0].name, v: memory(p.ways[0].mb), f: memory(free), t: memory(p.total_mb) })}</p>}
      {!p.fits && choose && (
        <div className="choices" role="radiogroup" aria-label={t('planChoose')}>
          {p.ways.map((w) => w.how && (
            <button key={w.how} type="button" role="radio" aria-checked={w.how === how} className="choice" onClick={() => choose(w.how!)}>
              <span>
                <b>{t(w.how === 'small' ? 'planSmall' : w.how === 'wait' ? 'planWait' : p.why === 'others' ? 'planAnyway' : 'planTurn', { m: w.name })}</b>
                <small>{t(w.how === 'small' ? 'planSmallHint' : w.how === 'wait' ? 'planWaitHint' : p.why === 'others' ? 'planAnywayHint' : 'planTurnHint', { v: memory(w.mb) })} {units > 0 && w.how !== 'wait' && !(w.how === 'turn' && p.why === 'others') && (whole ? t('planAll', { t: time(w.how) }) : `${capital(time(w.how))}.`)}</small>
              </span>
              {w.how === how && <Icon name="check" className="end" />}
            </button>
          ))}
        </div>
      )}
      {units > 0 && (p.fits || !choose) && <p>{t(whole ? 'planWhole' : 'planTime', { t: time() })}{p.ahead > 60 && ` ${t('planAhead', { t: duration(p.ahead, t) })}`}</p>}
      {units > 0 && !way.sure && <p className="hint">{t('planGuess')}</p>}
      {p.paused && <p className="hint">{t('planPaused')}</p>}
    </div>
  );
}

const STATES: Record<CardJob['state'], Key> = { working: 'jobWorks', voice: 'jobVoice', room: 'jobRoom', queued: 'jobQueued', paused: 'jobPaused', resting: 'jobQueued' };

function Work({ j }: { j: CardJob }) {
  const t = useT();
  const how = [t(STATES[j.state]), j.p !== null && `${Math.floor(j.p * 100)} %`, j.left !== null && j.state !== 'paused' && t('left', { t: duration(j.left, t) })].filter(Boolean).join(' · ');
  return (
    <li>
      <b>{t(`job_${j.kind}`)}{j.title ? ` · ${j.title}` : j.mine ? '' : ` · ${t('jobOther')}`}</b>
      {j.p !== null && <div className="meter"><i style={{ width: `${Math.max(2, j.p * 100)}%` }} /></div>}
      <small>{how}</small>
    </li>
  );
}

/** What there is in the memory of the graphics card of the server, and what it is doing. Everyone sees it; its administrator can free it. */
export function Card({ s, info }: { s: ServerConfig; info: ServerInfo }) {
  const t = useT();
  const [now, set] = useState<Now | null>(null);
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = runs(info);
  // An answer asked for before something was changed would undo it on the screen.
  const turn = useRef(0);
  const ask = async () => {
    const at = ++turn.current;
    try {
      const x = await getCard(s);
      if (at === turn.current) {
        set(x);
        setLost(false);
      }
    } catch {
      if (at === turn.current) setLost(true);
    }
  };
  useEffect(() => {
    void ask();
    const timer = setInterval(() => document.visibilityState === 'visible' && void ask(), 3000);
    return () => {
      turn.current++;
      clearInterval(timer);
    };
  }, [s.id]);
  const act = async (how: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await how();
      if (done) toast(done);
      await ask();
      void refreshServer();
    } catch (x) {
      toast(x instanceof ServerError && x.detail && x.problem === 'failed' ? x.detail : t(`p_${x instanceof ServerError ? x.problem : 'failed'}`), 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!now) return lost ? <div className="none"><p>{t('p_unreachable')}</p><button className="btn" onClick={() => void ask()}>{t('retry')}</button></div> : <span className="spin" />;
  const total = Math.max(1, now.total_mb);
  const free = Math.max(0, now.total_mb - now.used_mb);
  return (
    <>
      <section className="set vcard">
        <div>
          <p className="hint">{now.name}</p>
          <p className="title">{t('cardUsed', { v: memory(now.used_mb), t: memory(now.total_mb) })}</p>
        </div>
        <div className="slots" aria-hidden="true">
          {now.parts.map((p) => <i key={p.id} data-of={p.kind} style={{ width: `${(100 * p.mb) / total}%` }} />)}
          {now.others_mb > 0 && <i data-of="others" style={{ width: `${(100 * now.others_mb) / total}%` }} />}
        </div>
        <ul className="slotlist">
          {now.parts.map((p) => (
            <li key={p.id}>
              <i data-of={p.kind} />
              <span>
                <b>{p.name}</b>
                <small>{t(p.kind === 'voice' ? (p.busy ? 'partReads' : 'partVoice') : 'partText')}</small>
              </span>
              <em>{p.about && '≈ '}{memory(p.mb)}</em>
              {mine && (p.kind === 'voice'
                ? <button className="btn small" disabled={busy || p.busy} aria-label={t('cardFreeOf', { m: p.name })} onClick={() => void act(() => engineAction(s, p.id, 'unload'), t('cardFreed', { m: p.name }))}>{t('cardFree')}</button>
                // It only stays while there is work, and would come back at once.
                : <button className="btn small" disabled={busy} aria-label={t('cardStopOf', { m: p.name })} onClick={() => void act(() => pauseJobs(s, true).then(set), t('cardStopped', { m: p.name }))}>{t('cardStop')}</button>)}
            </li>
          ))}
          {now.known && <li><i data-of="others" /><span><b>{t('partOthers')}</b></span><em>{memory(now.others_mb)}</em></li>}
          <li><i data-of="free" /><span><b>{t('partFree')}</b></span><em>{memory(free)}</em></li>
        </ul>
        {!now.known && <p className="hint">{t('cardUnknown')}</p>}
        <p className="hint">{t(now.listening > 1 ? 'cardListenMany' : now.listening ? 'cardListenOne' : 'cardListenNone', { n: now.listening })}</p>
      </section>
      <section className="set">
        <h3>{t('cardJobs')}</h3>
        {now.jobs.length ? <ul className="jobs">{now.jobs.map((j, i) => <Work key={i} j={j} />)}</ul> : <p className="hint">{t('cardNoJobs')}</p>}
        {mine ? <Switch label={t('cardPause')} hint={t('cardPauseHint')} checked={now.paused} onChange={(on) => !busy && void act(() => pauseJobs(s, on).then(set))} /> : now.paused && <p className="hint">{t('cardPaused')}</p>}
      </section>
    </>
  );
}
