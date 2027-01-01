import { useEffect, useRef, useState } from 'react';
import { loadDeviceVoices } from './lib/device';
import { uiLang, useT } from './lib/i18n';
import { importFiles, importLink, importText, loadLibrary, store, toast } from './lib/library';
import { isNative, native, onReceive } from './lib/native';
import { parseMarkdown } from './lib/parse';
import { player } from './lib/player';
import { health } from './lib/server';
import { activeServer, applyTheme, settings, useSettings } from './lib/settings';
import { listen, refreshServer, status } from './lib/speech';
import { family as relatives } from './lib/family';
import { useStore } from './lib/store';
import { look, show } from './lib/update';
import { SAMPLE } from './sample';
import { Add } from './ui/Add';
import { Connect } from './ui/Connect';
import { Arrivals } from './ui/Devices';
import { AskWho, FamilyScreen, ProfileScreen } from './ui/Family';
import { Finder } from './ui/Finder';
import { Icon, Lyre } from './ui/icons';
import { Toasts } from './ui/kit';
import { Library, MiniPlayer } from './ui/Library';
import { Reader } from './ui/Reader';
import { back, go, useRoute } from './ui/router';
import { Export } from './ui/Export';
import { Notes } from './ui/Notes';
import { AskUnshare, Shared } from './ui/Shared';
import { SettingsScreen } from './ui/Settings';
import { SyncAsk } from './ui/Sync';
import { Update } from './ui/Update';
import { VoiceScreen } from './ui/Voice';

export function App() {
  const t = useT();
  const { name, arg } = useRoute();
  const [adding, setAdding] = useState(false);
  const [dropping, setDropping] = useState(false);
  const depth = useRef(0);
  const server = useSettings(activeServer);
  const st = useStore(status, (s) => s.state);
  const open = useStore(player, (s) => !!s.doc);
  const lang = useSettings((s) => uiLang(s.uiLang));
  const family = server?.use === 'family';

  useEffect(() => void (document.documentElement.lang = lang), [lang]);
  useEffect(() => {
    applyTheme();
    void loadLibrary();
    void refreshServer();
    void loadDeviceVoices();
    const back = () => document.visibilityState === 'visible' && void refreshServer();
    // The server says when something changes. This is for finding it again, and for older ones.
    const id = setInterval(back, 60000);
    const quiet = listen();
    document.addEventListener('visibilitychange', back);
    addEventListener('online', back);
    return () => {
      clearInterval(id);
      quiet();
      document.removeEventListener('visibilitychange', back);
      removeEventListener('online', back);
    };
  }, []);

  // A page served by a voice server, opened for the first time: offer to link them.
  useEffect(() => {
    const s = settings.get();
    if (s.servers.length || s.onboarded || name === 'pair' || name === 'connect' || !location.protocol.startsWith('http')) return;
    void (async () => {
      try {
        await health(location.origin + location.pathname.replace(/\/[^/]*$/, ''), 2500);
        if (!settings.get().servers.length) go('/connect');
      } catch {
        /* an ordinary web host */
      }
    })();
  }, []);

  useEffect(() => {
    const has = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => { if (has(e)) { e.preventDefault(); depth.current++; setDropping(true); } };
    const over = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (has(e) && --depth.current <= 0) { depth.current = 0; setDropping(false); } };
    const drop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDropping(false);
      const files = Array.from(e.dataTransfer!.files);
      go('/');
      void importFiles(files).then((d) => d.length === 1 && go(`/read/${d[0].id}`));
    };
    addEventListener('dragenter', enter);
    addEventListener('dragover', over);
    addEventListener('dragleave', leave);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragover', over);
      removeEventListener('dragleave', leave);
      removeEventListener('drop', drop);
    };
  }, []);

  // Android: documents opened with Aedo or shared to it.
  useEffect(
    () =>
      onReceive(({ files, text, title, pair, failed, update }) => {
        if (update) return void look().then(show);
        if (failed) return toast(t('receiveFailed'), 'error');
        if (pair !== undefined) return go(`/pair?${pair}`);
        const open = (d: { id: string }[]) => d.length === 1 && go(`/read/${d[0].id}`);
        go('/');
        if (files.length) return void importFiles(files).then(open);
        const link = /^\S*https?:\/\/\S+$/.exec(text?.trim() ?? '')?.[0] ?? (text && text.length < 400 ? /https?:\/\/\S+/.exec(text)?.[0] : undefined);
        void (link ? importLink(link) : importText(text ?? '', title ?? '')).then((d) => open([d])).catch(() => toast(t(link ? 'linkNeeds' : 'receiveFailed'), 'error'));
      }),
    [],
  );

  useEffect(() => {
    if (!isNative) return;
    const h = native.addListener('back', () => {
      if (!back()) void native.leave();
    });
    return () => void h.then((x) => x.remove());
  }, []);

  const sample = async () => {
    const s = SAMPLE[uiLang()];
    const d = await store(await parseMarkdown(s.text, s.title), 'markdown');
    go(`/read/${d.id}`);
  };

  const reading = name === 'read' && !!arg;
  const asks = useStore(relatives, (s) => s.asks.length > 0);
  const at = reading || name === '' || name === 'find' || name === 'shared' ? 'library' : name === 'connect' || name === 'pair' ? 'voice' : name;
  const links = [
    { id: 'library', to: '#/', icon: 'library', label: t('library') },
    ...(family ? [{ id: 'family', to: '#/family', icon: 'family', label: t('family') }] : []),
    { id: 'voice', to: '#/voice', icon: 'voice', label: t('voice') },
    { id: 'settings', to: '#/settings', icon: 'settings', label: t('settings') },
  ];
  return (
    <div className={reading ? 'frame reading' : 'frame'}>
      <nav className="side" aria-label="Aedo">
        <a className="brand title" href="#/"><Lyre size={30} />Aedo</a>
        {links.map((l) => <a key={l.id} className="nav" href={l.to} aria-current={l.id === at ? 'page' : undefined}><Icon name={l.icon} />{l.label}{l.id === 'family' && asks && <span className="dot asks"><span className="sr">{t('claims')}</span></span>}</a>)}
        <a className="srv" href={server ? '#/voice' : '#/connect'}>
          <span className={`dot ${server ? st : ''}`} />
          <span><b>{server ? server.name : t('noServer')}</b><small>{server ? t(st === 'online' ? 'online' : st === 'offline' ? 'offline' : 'checking') : t('connect')}</small></span>
        </a>
      </nav>
      <main className="view">
        {reading ? <Reader key={arg} id={arg} /> : name === 'voice' ? <VoiceScreen /> : name === 'settings' ? <SettingsScreen part={arg} /> : name === 'family' && family ? arg ? <ProfileScreen key={arg} id={arg} /> : <FamilyScreen /> : name === 'find' ? <Finder /> : name === 'shared' ? <Shared /> : name === 'connect' || name === 'pair' ? <Connect /> : <Library onAdd={() => setAdding(true)} onSample={() => void sample()} />}
        {!reading && name !== 'find' && open && <MiniPlayer />}
      </main>
      <nav className="tabs" aria-label="Aedo">
        {links.map((l) => (
          <a key={l.id} href={l.to} aria-current={l.id === at ? 'page' : undefined}>
            <Icon name={l.icon} size={23} />{l.label}
            {l.id === 'family' && asks && <span className="dot asks"><span className="sr">{t('claims')}</span></span>}
            {l.id === 'voice' && server && <span className={`dot ${st}`} />}
          </a>
        ))}
      </nav>
      {adding && <Add onClose={() => setAdding(false)} />}
      {dropping && <div className="drop title">{t('dropHere')}</div>}
      <AskUnshare />
      <AskWho reading={reading} />
      {!reading && <Arrivals />}
      {!reading && <SyncAsk />}
      <Notes />
      <Export />
      <Update />
      <Toasts />
    </div>
  );
}
