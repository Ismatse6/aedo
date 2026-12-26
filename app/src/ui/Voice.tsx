import { useState, type ReactNode } from 'react';
import { langName, uiLang, useT } from '../lib/i18n';
import { baseLang } from '../lib/lang';
import { library } from '../lib/library';
import { activeServer, settings, useSettings } from '../lib/settings';
import { isNative, native } from '../lib/native';
import { refreshServer, resolveVoice, runs, standInVoice, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { VoiceRef } from '../lib/types';
import { mainEngine, useFresh } from './Engines';
import { Icon } from './icons';
import { Switch } from './kit';
import { go } from './router';
import { useDeviceVoices, VoiceList, VoiceRow } from './VoicePicker';

/** What reads when the server does not answer. */
function StandIn({ lang, choose }: { lang: string; choose?: ReactNode }) {
  const t = useT();
  const { standIn, standInVoices } = useSettings((s) => s);
  const list = useDeviceVoices().filter((v) => baseLang(v.lang) === lang);
  const [all, setAll] = useState(false);
  const on = standInVoice(lang)?.id;
  const shown = all ? list : [...list.filter((v) => v.id === on), ...list.filter((v) => v.id !== on)].slice(0, 3);
  return (
    <section className="sec">
      <Switch label={t('standIn')} hint={t('standInHint')} checked={standIn} onChange={(v) => settings.set({ standIn: v })} />
      {standIn && (
        <div style={{ display: 'grid', gap: 10, marginTop: 10, justifyItems: 'start' }}>
          {choose}
          {list.length ? (
            <ul className="voices" style={{ width: '100%' }}>
              {shown.map((v) => <VoiceRow key={v.id} v={v} source="device" lang={lang} on={v.id === on} pick={(r) => settings.set({ standInVoices: { ...standInVoices, [lang]: r } })} />)}
            </ul>
          ) : <p className="hint">{t('standInNone')}</p>}
          <div className="row wrap">
            {list.length > 3 && <button className="btn small" aria-expanded={all} onClick={() => setAll(!all)}>{t('allVoices', { n: list.length })}<Icon name={all ? 'up' : 'down'} size={17} /></button>}
            {isNative && <button className="btn small quiet" onClick={() => void native.voiceSettings()}>{t('voiceSettings')}</button>}
          </div>
        </div>
      )}
    </section>
  );
}

export function VoiceScreen() {
  const t = useT();
  const server = useSettings(activeServer);
  const saved = useSettings((s) => s.voices);
  const st = useStore(status, (s) => s);
  const docs = useStore(library, (s) => s.docs);
  const langs = [...new Set([uiLang(), ...docs.map((d) => baseLang(d.lang)), ...Object.keys(saved), 'es', 'en'])];
  const [lang, setLang] = useState<string>(uiLang());
  // Without a server or an engine there is nothing to choose from.
  const device = useDeviceVoices().length > 0;
  const any = server ? st.voices.length > 0 : device;
  useFresh();

  const pick = (v: VoiceRef) => settings.set((s) => ({ voices: { ...s.voices, [lang]: v } }));
  const d = st.info?.device;
  const now = resolveVoice(lang);
  const main = mainEngine(st.info);
  // The others go on with the engine of the server.
  const alone = main && now?.source === server?.id && now?.engine !== main.id ? st.info?.engines.find((e) => e.id === now?.engine) : undefined;
  const langPicker = (
    <select className="field" style={{ width: 'auto', minHeight: 40 }} aria-label={t('voiceLang')} value={lang} onChange={(e) => setLang(e.target.value)}>
      {[...new Set([...langs, 'fr', 'it', 'pt', 'de', 'ja', 'zh'])].map((l) => <option key={l} value={l}>{langName(l)}</option>)}
    </select>
  );
  return (
    <div className="scroll">
      <div className="page">
        <header className="head"><h1 className="title">{t('voice')}</h1></header>
        {server ? (
          <div className="card">
            <div className="row">
              <span className={`dot ${st.state}`} />
              <div className="grow">
                <b style={{ fontWeight: 600 }}>{st.info?.name ?? server.name}</b>
                <p className="hint">{t(st.state === 'online' ? 'online' : st.state === 'offline' ? 'offline' : 'checking')}{d && ` · ${d.name}`}</p>
              </div>
              <button className="btn small" onClick={() => go('/settings/server')}>{t('servers')}</button>
            </div>
            {st.state === 'offline' && (
              <div className="row wrap" style={{ marginTop: 12 }}>
                <p className="err grow">{t(`p_${st.problem ?? 'unreachable'}`)}</p>
                <button className="btn small" onClick={() => void refreshServer()}>{t('retry')}</button>
                {st.problem === 'auth' && <button className="btn main small" onClick={() => go('/connect')}>{t('connect')}</button>}
              </div>
            )}
          </div>
        ) : (
          <button className="choice" style={{ padding: 20 }} onClick={() => go('/connect')}>
            <Icon name="server" size={28} />
            <span className="grow"><b>{t('connect')}</b><small>{t('connectBody')}</small></span>
            <Icon name="right" />
          </button>
        )}
        {st.state === 'online' && st.info && (runs(st.info) ? (
          <a className="choice" href="#/settings/engines" style={{ marginTop: 10 }}>
            <Icon name="voice" size={24} />
            <span><b>{t('engines')}</b><small>{mainEngine(st.info)?.name ?? t('noEngine')}</small></span>
            <Icon name="right" size={18} className="end" />
          </a>
        ) : !st.voices.length && <p className="hint" style={{ marginTop: 14 }}>{t('askEngine')}</p>)}
        {any && <section className="sec" style={{ display: 'grid', gap: 18 }}>
          <div className="row wrap">
            <h2 className="title grow" style={{ fontSize: 20 }}>{t('voicesFor', { l: langName(lang) })}</h2>
            {langPicker}
          </div>
          <VoiceList lang={lang} current={now} pick={pick} invite={false} own={!server} />
          {alone && <p className="hint">{t('onlyYouHear', { e: alone.name, d: main!.name })}</p>}
        </section>}
        {server && <StandIn lang={lang} choose={!any && langPicker} />}
      </div>
    </div>
  );
}
