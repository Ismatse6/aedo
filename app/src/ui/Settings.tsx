import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Notice } from '../../notices';
import { BETA, privacy, SOURCE, SUPPORT } from '../config';
import { audioUsage, clearAudio } from '../lib/db';
import { hideAll } from '../lib/family';
import { bytes, memory, uiLang, useT, type Key } from '../lib/i18n';
import { toast } from '../lib/library';
import { isNative, native } from '../lib/native';
import { liveUrl } from '../lib/server';
import { activeServer, lookOf, settings, useSettings } from '../lib/settings';
import { hasCard, refreshServer, runs, status } from '../lib/speech';
import { useStore } from '../lib/store';
import { show, update } from '../lib/update';
import { Listening, lookName, PageLook, ThemePicker } from './Appearance';
import { Card } from './Card';
import { Devices } from './Devices';
import { Downloads } from './Download';
import { Engines, mainEngine } from './Engines';
import { UsePicker } from './Family';
import { FeetSettings } from './Feet';
import { Backup } from './Backup';
import { Icon, Lyre } from './icons';
import { Command, IconButton, Segmented, Slider, Switch } from './kit';
import { installPrompt } from './pwa';
import { go } from './router';
import { ShelfRoom } from './Shared';
import { Syncing } from './Sync';
import { UploadRules } from './Uploads';

/** On a phone nobody has these keys at hand. */
const keyboard = !isNative && matchMedia('(any-hover: hover) and (any-pointer: fine)').matches;

/** With room for both, the list stays at the side of what is chosen. */
const roomy = matchMedia('(min-width: 960px)');
const useRoomy = () => useSyncExternalStore((f) => (roomy.addEventListener('change', f), () => roomy.removeEventListener('change', f)), () => roomy.matches);

type Part = 'look' | 'reading' | 'storage' | 'server' | 'sync' | 'use' | 'engines' | 'card' | 'room' | 'keys' | 'about' | 'licenses';
const TITLES: Record<Part, Key> = { look: 'st_look', reading: 'st_reading', storage: 'st_storage', server: 'st_server', sync: 'st_sync', use: 'st_use', engines: 'st_engines', card: 'st_card', room: 'st_room', keys: 'shortcuts', about: 'st_about', licenses: 'licenses' };
interface Row { id: Part; icon: string; says?: string; news?: boolean }

/** The server in use, once it has answered. */
const useServerInfo = () => {
  const s = useSettings(activeServer);
  const info = useStore(status, (x) => (x.state === 'online' && x.id === s?.id ? x.info : undefined));
  return { s, info };
};

export function SettingsScreen({ part }: { part?: string }) {
  const t = useT();
  const set = useSettings((x) => x);
  const { s, info } = useServerInfo();
  const st = useStore(status, (x) => x.state);
  const release = useStore(update, (x) => x.release);
  const wide = useRoomy();
  const l = info?.library;
  // What a server does not know, or is not for this person to change, does not appear.
  const groups: { title: string; tag?: boolean; rows: Row[] }[] = [
    {
      title: t('thisDevice'),
      rows: [
        { id: 'look', icon: 'moon', says: `${lookName(lookOf(set), t)} · ${t(`t_${set.theme}`)}` },
        { id: 'reading', icon: 'type', says: `${t(`f_${set.font}`)} · ${set.fontSize} px` },
        { id: 'storage', icon: 'download', says: t('st_storageHint') },
      ],
    },
    {
      title: s?.name ?? t('onServer'),
      tag: !!info?.owner,
      rows: [
        { id: 'server', icon: 'phone', says: info?.update ? t('updateTo', { v: info.update }) : s ? t(st === 'online' ? 'online' : st === 'offline' ? 'offline' : 'checking') : t('noServer'), news: !!info?.update },
        ...(info?.sync ? [{ id: 'sync' as const, icon: 'sync', says: t(!s?.sync || info.sync.state === 'off' ? 'syncOff' : info.sync.state === 'on' ? 'syncOn' : 'syncWaiting') }] : []),
        ...(info?.use ? [{ id: 'use' as const, icon: info.use === 'anonymous' ? 'globe' : 'family', says: t(`u_${info.use}`) }] : []),
        ...(info && runs(info) ? [{ id: 'engines' as const, icon: 'voice', says: mainEngine(info)?.name ?? t('noEngine') }] : []),
        ...(info && hasCard(info) ? [{ id: 'card' as const, icon: 'chip', says: info.paused ? t('jobPaused') : info.device.vram_used_mb > 0 ? t('cardUsed', { v: memory(info.device.vram_used_mb), t: memory(info.device.vram_total_mb) }) : info.device.name }] : []),
        ...(l?.limit ? [{ id: 'room' as const, icon: 'library', says: t('roomUsed', { v: bytes(l.used ?? 0), m: bytes(l.limit) }) }] : []),
      ],
    },
    {
      title: 'Aedo',
      rows: [
        ...(keyboard ? [{ id: 'keys' as const, icon: 'keyboard' }] : []),
        { id: 'about', icon: 'info', says: release ? t('updateTo', { v: release.version }) : __APP_VERSION__, news: !!release },
      ],
    },
  ];
  const asked = part && part in TITLES ? (part as Part) : undefined;
  const now = asked ?? (wide ? 'look' : undefined);
  const list = (
    <nav className="prefs" aria-label={t('settings')}>
      {groups.map((g) => (
        <section key={g.title}>
          <h2>{g.title}{g.tag && <em className="tag on">{t('ofOwner')}</em>}</h2>
          <ul>
            {g.rows.map((r) => (
              <li key={r.id}>
                <a href={`#/settings/${r.id}`} aria-current={r.id === (now === 'licenses' ? 'about' : now) ? 'page' : undefined}>
                  <Icon name={r.icon} size={20} />
                  <span><b>{t(TITLES[r.id])}</b>{r.says && <small>{r.says}</small>}</span>
                  {r.news && <i className="dot asks" />}
                  <Icon name="right" size={17} className="end" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
  const body = now && <Body part={now} />;
  if (wide)
    return (
      <div className="scroll">
        <div className="page two">
          <header className="head"><h1 className="title">{t('settings')}</h1></header>
          {list}
          <div className="pref" key={now}><h2 className="title">{t(TITLES[now!])}</h2>{body}</div>
        </div>
      </div>
    );
  return (
    <div className="scroll" key={now ?? ''}>
      <div className="page slim">
        {now ? (
          <>
            <header className="head sub"><IconButton icon="back" label={t('back')} onClick={() => go(now === 'licenses' ? '/settings/about' : '/settings')} /><h1 className="title">{t(TITLES[now])}</h1></header>
            <div className="pref">{body}</div>
          </>
        ) : (
          <>
            <header className="head"><h1 className="title">{t('settings')}</h1></header>
            {list}
          </>
        )}
      </div>
    </div>
  );
}

function Body({ part }: { part: Part }) {
  switch (part) {
    case 'look': return <Look />;
    case 'reading': return <Reading />;
    case 'storage': return <Storage />;
    case 'server': return <Servers />;
    case 'sync': return <OfServer>{(x) => (x.info.sync ? <Syncing key={x.s.id} {...x} /> : null)}</OfServer>;
    case 'use': return <OfServer>{() => <UsePicker />}</OfServer>;
    case 'engines': return <OfServer>{(x) => <TheEngines {...x} />}</OfServer>;
    case 'card': return <OfServer>{(x) => <Card key={x.s.id} {...x} />}</OfServer>;
    case 'room': return <OfServer>{(x) => <><ShelfRoom /><UploadRules {...x} /></>}</OfServer>;
    case 'keys': return <Keys />;
    case 'about': return <About />;
    case 'licenses': return <Licenses />;
  }
}

/** What only the server knows, while it answers. */
function OfServer({ children }: { children: (x: { s: NonNullable<ReturnType<typeof activeServer>>; info: NonNullable<ReturnType<typeof useServerInfo>['info']> }) => ReactNode }) {
  const t = useT();
  const { s, info } = useServerInfo();
  const st = useStore(status, (x) => x);
  if (s && info) return children({ s, info });
  if (!s) return <button className="choice" onClick={() => go('/connect')}><Icon name="plus" /><b>{t('connect')}</b></button>;
  if (st.state !== 'offline') return <span className="spin" />;
  return <div className="none"><p>{t(`p_${st.problem ?? 'unreachable'}`)}</p><button className="btn" onClick={() => void refreshServer()}>{t('retry')}</button></div>;
}

function TheEngines(x: Parameters<typeof Engines>[0]) {
  const t = useT();
  return runs(x.info) ? <Engines {...x} /> : <p className="hint">{t('ownerDecides')}</p>;
}

function Look() {
  const t = useT();
  const s = useSettings((x) => x.uiLang);
  return (
    <section className="set">
      <ThemePicker />
      <div className="setrow stack">
        <span>{t('language')}</span>
        <Segmented label={t('language')} value={s} onChange={(uiLang) => settings.set({ uiLang })} options={[{ value: 'en', label: 'English' }, { value: 'es', label: 'Español' }]} />
      </div>
    </section>
  );
}

function Reading() {
  const t = useT();
  const s = useSettings((x) => x);
  return (
    <>
      <section className="set">
        <h3>{t('thePage')}</h3>
        <PageLook />
      </section>
      <section>
        <h3>{t('whileListening')}</h3>
        <Listening />
      </section>
      <FeetSettings />
      <section>
        <h3>{t('skipping')}</h3>
        <Switch label={t('skipCitations')} hint={t('skipCitationsHint')} checked={s.skipCitations} onChange={(skipCitations) => settings.set({ skipCitations })} />
        <Switch label={t('skipRefs')} hint={t('skipRefsHint')} checked={s.skipRefs} onChange={(skipRefs) => settings.set({ skipRefs })} />
        <Switch label={t('skipUrls')} hint={t('skipUrlsHint')} checked={s.skipUrls} onChange={(skipUrls) => settings.set({ skipUrls })} />
        <Switch label={t('skipParens')} hint={t('skipParensHint')} checked={s.skipParens} onChange={(skipParens) => settings.set({ skipParens })} />
      </section>
    </>
  );
}

function Storage() {
  const t = useT();
  const s = useSettings((x) => x);
  const [used, setUsed] = useState<number | null>(null);
  const count = () => void audioUsage().then((u) => setUsed(u)).catch(() => setUsed(0));
  useEffect(count, []);
  return (
    <>
      <section>
        <Switch label={t('catalog')} hint={t('catalogHint')} checked={s.catalog} onChange={(catalog) => settings.set({ catalog })} />
      </section>
      <section className="set">
        <Downloads />
        <div className="setrow">
          <span>{used === null ? '…' : t('cacheUsed', { v: bytes(used) })}</span>
          <button className="btn small" disabled={!used} onClick={() => void clearAudio().then(() => { count(); toast(t('cleared')); })}>{t('clearCache')}</button>
        </div>
        <div>
          <div className="row"><span className="grow">{t('cacheLimit')}</span><span className="hint">{bytes(s.audioLimitMb * 1e6)}</span></div>
          <Slider label={t('cacheLimit')} text={bytes(s.audioLimitMb * 1e6)} min={100} max={5000} step={100} value={s.audioLimitMb} onChange={(audioLimitMb) => settings.set({ audioLimitMb })} />
        </div>
      </section>
      <Backup />
    </>
  );
}

function Servers() {
  const t = useT();
  const s = useSettings((x) => x);
  const st = useStore(status, (x) => x.state);
  const current = activeServer(s);
  const { info } = useServerInfo();
  const [link, setLink] = useState(false);
  return (
    <section className="choices">
      {link && current && <Devices server={current} onClose={() => setLink(false)} />}
      {s.servers.map((x) => (
        <div key={x.id} className="card srvcard">
          <div className="row">
            <span className={`dot ${x.id === current?.id ? st : ''}`} />
            <div className="grow"><b>{x.name}</b><p className="hint">{liveUrl(x).replace(/^https?:\/\//, '')}</p></div>
            {x.id === current?.id && s.servers.length > 1 && <span className="tag on">{t('active')}</span>}
          </div>
          <div className="row wrap">
            {x.id === current?.id ? x.kind === 'aedo' && <button className="btn small" disabled={st !== 'online'} onClick={() => setLink(true)}><Icon name="phone" size={18} />{t('manage')}</button> : <button className="btn small" onClick={() => { settings.set({ activeServer: x.id }); void refreshServer(); }}>{t('use')}</button>}
            <button
              className="btn small quiet danger"
              onClick={() => {
                const before = settings.get();
                hideAll(x);
                settings.set({ servers: before.servers.filter((y) => y.id !== x.id), activeServer: before.activeServer === x.id ? null : before.activeServer });
                void refreshServer();
                toast(`${t('disconnect')}: ${x.name}`, 'info', { label: t('undo'), run: () => { settings.set({ servers: before.servers, activeServer: before.activeServer }); void refreshServer(); } });
              }}
            >
              {t('disconnect')}
            </button>
          </div>
          {x.id === current?.id && info?.update && (
            <div className="srvnew">
              <p><b>{t('serverNew', { v: info.update })}</b></p>
              <p className="hint">{t('serverNewHint')}</p>
              <Command code="aedo-server update" />
            </div>
          )}
        </div>
      ))}
      <button className="choice" onClick={() => go('/connect')}><Icon name="plus" /><b>{t('connect')}</b></button>
    </section>
  );
}

function Keys() {
  const t = useT();
  return (
    <dl className="keys">
      <dt><kbd>␣</kbd></dt><dd>{t('sc_play')}</dd>
      <dt><kbd>←</kbd><kbd>→</kbd></dt><dd>{t('sc_sent')}</dd>
      <dt><kbd>⇧</kbd><kbd>←</kbd><kbd>→</kbd></dt><dd>{t('sc_para')}</dd>
      <dt><kbd>−</kbd><kbd>+</kbd></dt><dd>{t('sc_speed')}</dd>
      <dt><kbd>/</kbd></dt><dd>{t('sc_find')}</dd>
      <dt><kbd>M</kbd></dt><dd>{t('sc_mark')}</dd>
      <dt><kbd>O</kbd></dt><dd>{t('sc_view')}</dd>
    </dl>
  );
}

function About() {
  const t = useT();
  const on = useSettings((x) => x.updateNotices);
  const release = useStore(update, (x) => x.release);
  const install = useStore(installPrompt, (x) => x.event);
  return (
    <>
      <section className="about-app">
        <Lyre size={44} />
        <div>
          <b className="title">{BETA ? 'Aedo Beta' : 'Aedo'} {__APP_VERSION__}</b>
          <p>{t('aboutBody')}</p>
          {release && <button className="btn small main" onClick={show}>{t('updateTo', { v: release.version })}</button>}
          {install && <button className="btn small" onClick={() => void install.prompt()}><Icon name="phone" size={18} />{t('installApp')}</button>}
        </div>
      </section>
      {isNative && !BETA && <Switch label={t('updateNotices')} hint={t('updateNoticesHint')} checked={on} onChange={(updateNotices) => { settings.set({ updateNotices }); void native.updateNotices({ on: updateNotices }); }} />}
      <section className="legal">
        <p>© 2026 ismatse6. {t('freeSoftware')}</p>
        <p>
          <a href={SOURCE} target="_blank" rel="noopener">{t('sourceCode')}</a>
          <a href="#/settings/licenses">{t('licenses')}</a>
          <a href={privacy(uiLang())} target="_blank" rel="noopener">{t('privacy')}</a>
          <a href={SUPPORT} target="_blank" rel="noopener">{t('support')}</a>
        </p>
      </section>
    </>
  );
}

function Licenses() {
  const t = useT();
  const [all, setAll] = useState<Notice[] | null>();
  useEffect(() => {
    fetch('./licenses.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then(setAll, () => setAll(null));
  }, []);
  if (all === null) return <p className="hint">{t('licensesFailed')}</p>;
  return (
    <section className="licenses">
      <p className="hint">{t('licensesHint')}</p>
      {all?.map((n) => (
        <details key={`${n.name} ${n.version}`}>
          <summary><b>{n.name}</b><small>{[n.version, n.license].filter(Boolean).join(' · ')}</small></summary>
          <pre>{n.text}</pre>
        </details>
      ))}
    </section>
  );
}
