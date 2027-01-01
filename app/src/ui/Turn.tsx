import { useMemo, useState } from 'react';
import { duration, langName, useT, uiLang, type Key } from '../lib/i18n';
import { baseLang } from '../lib/lang';
import { patchDoc, turnTo } from '../lib/player';
import { useSettings, activeServer } from '../lib/settings';
import { runs, speaks, status } from '../lib/speech';
import { useForecast } from '../lib/plan';
import { useStore } from '../lib/store';
import { follow, translating, turnHow, turningOf, wanted } from '../lib/tongue';
import type { DocMeta, How } from '../lib/types';
import { Icon } from './icons';
import { Estimate } from './Card';
import { Going, Sheet, type GoingProps } from './kit';
import { go } from './router';

/** Whether there is anything to offer: this server translates, could learn to, or the document already has a translation. */
export function useTurns(d: DocMeta | null): boolean {
  const can = useStore(status, (s) => !!s.info?.translate?.length || (!!s.info?.texts && runs(s.info)));
  return !!d?.tongue || can;
}

/** How the translation of a document is going, in a few words. */
export function useTurning(d: DocMeta): GoingProps | null {
  const t = useT();
  const s = useStore(translating, () => turningOf(d.id, d.tongue?.to));
  if (!s?.total) return null;
  const share = s.done / s.total;
  if (s.state === 'failed') return { text: s.detail || t('turnFailed'), share, bad: true };
  const key = ({ working: 'turning', resting: 'turnRests', queued: 'castQueue', waiting: 'turnVoice', room: 'jobsRoom', paused: 'jobsPaused', off: 'turnWaits' } as const)[s.state];
  return { text: [`${t(key)}: ${Math.floor(share * 100)} %`, s.left !== undefined && t('left', { t: duration(s.left, t) })].filter(Boolean).join(' · '), share, stuck: s.state === 'waiting' || s.state === 'room' };
}

/** Chooses the language, and says how it is going. */
export function Turn({ d, own, onClose }: { d: DocMeta; /** The language of the original. */ own: string; onClose: () => void }) {
  const t = useT();
  const { info, voices, state } = useStore(status, (s) => s);
  const aedo = useSettings((s) => activeServer(s)?.kind === 'aedo');
  const langs = useMemo(() => {
    const name = (l: string) => langName(l);
    const read = (l: string) => voices.some((v) => speaks(v, l));
    return (info?.translate ?? []).filter((l) => l !== baseLang(own)).map((l) => ({ l, name: name(l), read: read(l) })).sort((a, b) => Number(b.read) - Number(a.read) || a.name.localeCompare(b.name));
  }, [info, voices, own]);
  const [to, setTo] = useState(d.tongue?.to ?? wanted({ ...d, lang: own }, uiLang()));
  const now = useTurning(d);
  const mine = d.tongue?.to === to ? d.tongue : undefined;
  const [how, setHow] = useState<How | undefined>(mine?.how);
  const busy = !!mine && !!now && !now.bad;
  const plan = useForecast(langs.some((x) => x.l === to) && (!busy || now.stuck) ? `translate?lang=${encodeURIComponent(to)}` : null, how);
  const left = d.chars * (1 - (mine ? (now?.share ?? 0) : 0));
  const choose = (x: How) => {
    setHow(x);
    if (!mine) return;
    void patchDoc(d.id, { tongue: { ...mine, how: x } });
    turnHow(d.id, to, x);
  };
  const working = !!info?.texts?.some((e) => e.state === 'installing');
  return (
    <Sheet title={t('translate')} onClose={onClose} calm>
      <p className="hint">{t('turnHint')}</p>
      {now && <Going {...now} />}
      {langs.length ? (
        <>
          <label className="setrow">
            {t('turnInto')}
            <select className="field" style={{ width: 'auto' }} value={to} onChange={(e) => setTo(e.target.value)}>
              {!langs.some((x) => x.l === to) && <option value={to}>{langName(to)}</option>}
              {langs.map((x) => <option key={x.l} value={x.l}>{x.read ? x.name : t('turnNoVoice', { l: x.name })}</option>)}
            </select>
          </label>
          {plan && <Estimate f={plan} units={left} whole={!mine?.whole} choose={choose} />}
          <div className="row wrap end">
            {d.tongue && now && !now.bad && <button className="btn" onClick={() => { void patchDoc(d.id, { tongue: { ...d.tongue!, whole: true } }).then(() => follow(d, d.tongue!.to, [d.position.chapter, 0], 'whole')).catch(() => {}); onClose(); }}>{t('turnWhole')}</button>}
            <button className="btn main" disabled={!langs.some((x) => x.l === to)} onClick={() => { void turnTo(d.id, to, plan?.how); onClose(); }}><Icon name="translate" size={19} />{t('translate')}</button>
          </div>
        </>
      ) : state === 'online' && aedo && info?.texts ? (
        <>
          <p>{t(working ? 'turnInstalling' : runs(info) ? 'turnNeeds' : 'turnNeedsOwner')}</p>
          {runs(info) && <button className="btn main" onClick={() => go('/settings/engines')}>{t('st_engines' as Key)}</button>}
        </>
      ) : (
        <p>{t(state === 'online' ? 'turnOld' : 'turnOffline')}</p>
      )}
    </Sheet>
  );
}
