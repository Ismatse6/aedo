import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { getUploads, ServerError, setUploads } from '../lib/server';
import { stopSharing } from '../lib/shared';
import { refreshServer, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { ServerConfig, ServerInfo, Uploads } from '../lib/types';
import { Segmented, Switch } from './kit';

const DAY = [1, 2, 3, 5, 10, 20, 50, 100];

/** Who may upload books and how many a day. Its administrator decides; the others see what is left for them. */
export function UploadRules({ s, info }: { s: ServerConfig; info: ServerInfo }) {
  const u = info.library?.upload;
  // An older server lets everyone.
  if (!u) return null;
  return info.owner ? <Rules s={s} seen={info.changes} /> : <UploadNote s={s} />;
}

function Rules({ s, seen }: { s: ServerConfig; seen?: string }) {
  const t = useT();
  const [u, setU] = useState<Uploads | null>(null);
  const oops = (e: unknown) => toast(e instanceof ServerError && e.problem === 'failed' && e.detail ? e.detail : t('p_unreachable'), 'error');
  useEffect(() => {
    let live = true;
    void getUploads(s).then((x) => live && setU(x)).catch(oops);
    return () => void (live = false);
  }, [s.id, seen]);
  if (!u) return <span className="spin" />;
  const set = (o: Parameters<typeof setUploads>[1]) => void setUploads(s, o).then((x) => { setU(x); void refreshServer(); }).catch(oops);
  const family = s.use === 'family';
  return (
    <section className="set">
      <h3>{t('uploadWho')}</h3>
      <Segmented label={t('uploadWho')} value={u.who} onChange={(who) => set({ who })} options={[{ value: 'all', label: t('uploadAll') }, { value: 'some', label: t('uploadSome') }]} />
      {u.who === 'some' && (
        <div>
          {u.people.map((p) =>
            p.admin ? (
              <div key={p.id} className="setrow"><span>{p.name}</span><span className="tag on">{t('ofOwner')}</span></div>
            ) : (
              <Switch key={p.id} label={p.name} hint={p.today ? t(p.today > 1 ? 'uploadedN' : 'uploaded1', { n: p.today }) : undefined} checked={p.may} onChange={(may) => set({ id: p.id, may })} />
            ),
          )}
          <p className="hint">{t(family ? 'uploadSomeHint' : 'uploadSomeDevices')}</p>
        </div>
      )}
      <label className="setrow">
        <span>{t(family ? 'uploadDay' : 'uploadDayDevice')}</span>
        <select className="field" style={{ width: 'auto' }} value={u.day ?? 0} onChange={(e) => set({ day: Number(e.target.value) || null })}>
          <option value={0}>{t('uploadNoLimit')}</option>
          {[...new Set([...DAY, ...(u.day ? [u.day] : [])])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{t(n === 1 ? 'roomBook' : 'roomBooks', { n })}</option>)}
        </select>
      </label>
      <p className="hint">{t('uploadDayHint')}</p>
    </section>
  );
}

/** What I may upload today, when it is not whatever I want. */
export function UploadNote({ s, waiting = 0 }: { s: ServerConfig; /** Books of mine that wait for their turn. */ waiting?: number }) {
  const t = useT();
  const u = useStore(status, (x) => (x.id === s.id ? x.info?.library?.upload : undefined));
  if (s.noUpload) return <p className="hint">{t('uploadNo', { s: s.name })}</p>;
  if (!u || u.day === null || u.left === null) return null;
  const said = u.left ? t(u.left === 1 ? 'uploadLeft1' : 'uploadLeft', { n: u.left, m: u.day }) : t('uploadNone', { m: u.day });
  if (u.left || !waiting) return <p className="hint">{said}</p>;
  return (
    <div className="batch" role="status">
      <span>{said} {t(waiting === 1 ? 'uploadWaits1' : 'uploadWaits', { n: waiting })}</span>
      <button className="btn small quiet" onClick={() => void stopSharing()}>{t('uploadDrop')}</button>
    </div>
  );
}
