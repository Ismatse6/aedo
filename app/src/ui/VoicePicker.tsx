import { useEffect, useState } from 'react';
import { deviceVoices } from '../lib/device';
import { langName, useT } from '../lib/i18n';
import { baseLang } from '../lib/lang';
import { toast } from '../lib/library';
import { player, setVoice } from '../lib/player';
import { playPreview, preview, stopPreview, voiceKey } from '../lib/preview';
import { ServerError } from '../lib/server';
import { activeServer, useSettings } from '../lib/settings';
import { speaks, status, toRef } from '../lib/speech';
import { useStore } from '../lib/store';
import type { Voice, VoiceRef } from '../lib/types';
import { Sheet, Switch } from './kit';
import { Icon } from './icons';
import { go } from './router';

export const useDeviceVoices = (): Voice[] => useStore(deviceVoices, (s) => s.list);

export function VoiceRow({ v, source, lang, on, pick }: { v: Voice; source: string; lang: string; on: boolean; pick: (r: VoiceRef) => void }) {
  const t = useT();
  const ref = toRef(v, source);
  const p = useStore(preview, (s) => (s.key === voiceKey(ref) ? (s.loading ? 'loading' : 'on') : ''));
  const detail = [v.description || (v.lang && v.lang !== 'multi' ? langName(v.lang) : ''), v.network && t('needsNet')].filter(Boolean).join(' · ');
  return (
    <li className={on ? 'v on' : 'v'}>
      <button
        className={`ib ${p}`}
        aria-label={`${t('preview')}: ${v.name}`}
        title={t('preview')}
        onClick={() => playPreview(ref, lang).catch((e: unknown) => toast(t(`p_${e instanceof ServerError ? e.problem : 'failed'}`), 'error'))}
      >
        {p === 'loading' ? <span className="spin" /> : <Icon name={p ? 'pause' : 'play'} size={19} />}
      </button>
      <button aria-pressed={on} onClick={() => pick(ref)}>
        <b>{v.name}</b>
        {detail && <small>{detail}</small>}
      </button>
    </li>
  );
}

export function VoiceList({ lang, current, pick, invite = true, own = true }: { lang: string; current: VoiceRef | null; pick: (r: VoiceRef) => void; invite?: boolean; own?: boolean }) {
  const t = useT();
  const server = useSettings(activeServer);
  const st = useStore(status, (s) => s);
  const engines = st.info?.engines;
  const device = useDeviceVoices();
  const [others, setOthers] = useState(false);
  useEffect(() => stopPreview, []);
  const isOn = (v: Voice, src: string) => !!current && current.source === src && current.engine === v.engine && current.id === v.id;
  const mine = st.voices.filter((v) => speaks(v, lang)).sort((a, b) => Number(b.native ?? false) - Number(a.native ?? false));
  const rest = st.voices.filter((v) => !speaks(v, lang));
  const dev = own ? device.filter((v) => baseLang(v.lang) === baseLang(lang)) : [];
  const groups = [...new Set(mine.map((v) => v.engine))];
  return (
    <>
      {server && st.state === 'checking' && <p className="hint">{t('loadingVoices')}</p>}
      {server && invite && st.state === 'offline' && <p className="err">{t(`p_${st.problem ?? 'unreachable'}`)}</p>}
      {groups.map((g) => (
        <section key={g}>
          <h3 style={{ fontSize: 15, marginBottom: 8 }}>{engines?.find((e) => e.id === g)?.name ?? server?.name}</h3>
          <ul className="voices">
            {mine.filter((v) => v.engine === g).map((v) => <VoiceRow key={v.id} v={v} source={server!.id} lang={lang} on={isOn(v, server!.id)} pick={pick} />)}
          </ul>
        </section>
      ))}
      {!server && invite && (
        <button className="choice" onClick={() => go('/connect')}>
          <Icon name="server" size={24} />
          <span><b>{t('connect')}</b><small>{t('connectBody')}</small></span>
        </button>
      )}
      {dev.length > 0 && (
        <section>
          <h3 style={{ fontSize: 15 }}>{t('deviceVoices')}</h3>
          <p className="hint" style={{ marginBottom: 8 }}>{t('deviceHint')}</p>
          <ul className="voices">
            {dev.slice(0, 24).map((v) => <VoiceRow key={v.id} v={v} source="device" lang={lang} on={isOn(v, 'device')} pick={pick} />)}
          </ul>
        </section>
      )}
      {/* With the server off there may well be some: they are just out of reach. */}
      {!mine.length && !dev.length && st.state !== 'offline' && st.state !== 'checking' && (st.voices.length > 0 || device.length > 0) && <p className="hint">{t('noVoices')}</p>}
      {rest.length > 0 && (
        <section>
          <button className="btn small" aria-expanded={others} onClick={() => setOthers(!others)}>{t('otherVoices')}<Icon name={others ? 'up' : 'down'} size={17} /></button>
          {others && (
            <ul className="voices" style={{ marginTop: 10 }}>
              {rest.map((v) => <VoiceRow key={v.engine + v.id} v={v} source={server!.id} lang={baseLang(v.lang)} on={isOn(v, server!.id)} pick={pick} />)}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

export function VoicePicker({ lang, onClose }: { lang: string; onClose: () => void }) {
  const t = useT();
  const { voice, doc } = useStore(player, (s) => s);
  const [only, setOnly] = useState(!!doc?.voice);
  return (
    <Sheet wide title={t('chooseVoice')} onClose={onClose}>
      <VoiceList lang={lang} current={voice} pick={(v) => void setVoice(v, only)} />
      <Switch label={t('useForDoc')} checked={only} onChange={(v) => { setOnly(v); if (voice) void setVoice(voice, v); }} />
    </Sheet>
  );
}
