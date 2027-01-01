import { useEffect, useState } from 'react';
import { bytes, memory, useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { engineAction, ServerError } from '../lib/server';
import { refreshServer, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { EngineInfo, ServerConfig, ServerInfo } from '../lib/types';
import { Icon } from './icons';
import { MenuButton } from './kit';

/** Asks the server often while its engines are on screen, and more so while one is being installed. */
export function useFresh() {
  const working = useStore(status, (s) => !!s.info && [...s.info.engines, ...(s.info.ocr ? [s.info.ocr] : []), ...(s.info.texts ?? [])].some((e) => e.state === 'installing' || e.state === 'loading'));
  const id = useStore(status, (s) => s.id);
  useEffect(() => {
    void refreshServer();
    const timer = setInterval(() => document.visibilityState === 'visible' && void refreshServer(), working ? 1500 : 12000);
    return () => clearInterval(timer);
  }, [working, id]);
}

/** The one that reads for everyone. */
export const mainEngine = (i?: ServerInfo) => i?.engines.find((e) => e.id === i.default_engine) ?? i?.engines.find((e) => e.state === 'ready');

/** `chosen` is the one of the server, for everyone. Another can be loaded for a while, for whoever listens to it. */
function Engine({ e, server, chosen, text }: { e: EngineInfo; server: ServerConfig; chosen: boolean; /** A language model: it wakes up by itself when it is needed. */ text?: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const act = async (a: 'install' | 'load' | 'remove' | 'unload' | 'cancel') => {
    setBusy(true);
    try {
      await engineAction(server, e.id, a);
      await refreshServer();
    } catch (x) {
      toast(x instanceof ServerError && x.detail && x.problem === 'failed' ? x.detail : t(`p_${x instanceof ServerError ? x.problem : 'failed'}`), 'error');
    } finally {
      setBusy(false);
    }
  };

  const working = e.state === 'installing' || e.state === 'loading';
  const reader = e.id === 'ocr';
  const gb = (mb: number) => bytes(mb * 1e6);
  return (
    <article className="card eng">
      <div className="row">
        <h3 className="grow">
          {reader ? t('scanReader') : e.name}
          {chosen && e.state === 'ready' ? <span className="tag on">{t('ready')}</span> : chosen && e.state === 'installed' ? <span className="tag off">{t('resting')}</span> : text && e.state === 'ready' ? <span className="tag on">{t('ready')}</span> : text && e.state === 'installed' ? <span className="tag off">{t('installed')}</span> : !reader && e.recommended && <span className="tag">{t('recommended')}</span>}
        </h3>
        {!working && (e.state === 'available' || ((reader || text) && e.state === 'error')) && <button className="btn main small" disabled={busy || !e.fits} onClick={() => void act('install')}>{t(e.state === 'error' ? 'retry' : 'install')}</button>}
        {!working && !reader && !text && (e.state === 'installed' || e.state === 'error' || (e.state === 'ready' && !chosen)) && <button className="btn main small" disabled={busy || !e.fits} onClick={() => void act('load')}>{t(e.state === 'error' ? 'retry' : 'load')}</button>}
        {['ready', 'installed', 'error'].includes(e.state) && (
          <MenuButton
            label={t('more')}
            items={[
              ...(e.state === 'ready' && e.vram_mb > 0 ? [{ label: t('freeCard'), icon: 'pause', run: () => void act('unload') }] : []),
              { label: t('remove'), icon: 'trash', danger: true, run: () => void act('remove') },
            ]}
          ><Icon name="more" /></MenuButton>
        )}
      </div>
      <p className="hint">{reader ? t('scanReaderHint') : e.description}</p>
      {working && (
        <div style={{ marginTop: 12, display: 'grid', gap: 6 }} role="status">
          <div className={e.progress?.percent == null ? 'meter idle' : 'meter'}><i style={e.progress?.percent == null ? undefined : { width: `${e.progress.percent}%` }} /></div>
          <div className="row"><p className="hint grow">{e.progress?.step || t(e.state === 'loading' ? 'loading' : 'installing')}{e.progress?.percent != null && ` · ${Math.round(e.progress.percent)} %`}</p>
          {e.state === 'installing' && <button className="btn small quiet" disabled={busy} onClick={() => void act('cancel')}>{t('cancelInstall')}</button>}</div>
        </div>
      )}
      {e.error && e.state === 'error' && <p className="err" style={{ marginTop: 8 }}>{e.error}</p>}
      <div className="facts">
        {!e.fits ? <span className="err">{e.problem || t('noFit', { v: gb(e.vram_mb) })}</span> : e.vram_mb > 0 && <span>{t('vram', { v: gb(e.vram_mb) })}</span>}
        <span>{t('disk', { v: gb(e.disk_mb) })}</span>
        <span>{t('license', { l: e.license })}</span>
      </div>
    </article>
  );
}

/** What reads the books, and the pages that are pictures. Only for the administrator of the server. */
export function Engines({ s, info }: { s: ServerConfig; info: ServerInfo }) {
  const t = useT();
  useFresh();
  const d = info.device;
  const main = mainEngine(info)?.id;
  return (
    <section className="set">
      <p className="hint">{t('enginesHint')}</p>
      {info.card && d.kind !== 'cpu' ? (
        <a className="choice" href="#/settings/card"><Icon name="chip" /><span><b>{t('st_card')}</b>{d.vram_used_mb > 0 && <small>{t('cardUsed', { v: memory(d.vram_used_mb), t: memory(d.vram_total_mb) })}</small>}</span><Icon name="right" size={17} className="end" /></a>
      ) : d.vram_used_mb > 0 && (
        <div className="grid-tight">
          <div className="row hint"><span className="grow">{t('memory')} · {d.name}</span><span>{bytes(d.vram_used_mb * 1e6)} / {bytes(d.vram_total_mb * 1e6)}</span></div>
          <div className="meter"><i style={{ width: `${(d.vram_used_mb / d.vram_total_mb) * 100}%` }} /></div>
        </div>
      )}
      <div>
        {info.engines.map((e) => <Engine key={e.id} e={e} server={s} chosen={e.id === main} />)}
        {info.ocr && <Engine e={info.ocr} server={s} chosen={false} />}
      </div>
      {!!info.texts?.length && (
        <div>
          <h2 className="title" style={{ fontSize: 21, margin: '10px 0 4px' }}>{t('textEngines')}</h2>
          <p className="hint" style={{ marginBottom: 12 }}>{t('textEnginesHint')}</p>
          {info.texts.map((e) => <Engine key={e.id} e={e} server={s} chosen={false} text />)}
        </div>
      )}
    </section>
  );
}
