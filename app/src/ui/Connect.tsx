import { useEffect, useRef, useState } from 'react';
import { APK, BETA, INSTALL, INTENT, PORT, SITE } from '../config';
import { uiLang, useT } from '../lib/i18n';
import { toast } from '../lib/library';
import { isNative } from '../lib/native';
import { health, normalizeUrl, pair, parsePairLink, ServerError, testOpenai, type Health } from '../lib/server';
import { settings } from '../lib/settings';
import { refreshServer } from '../lib/speech';
import { fresh } from '../lib/family';
import type { ServerConfig } from '../lib/types';
import { Icon, Lyre } from './icons';
import { Command, IconButton, Segmented, Sheet } from './kit';
import { go, useRoute } from './router';

export function addServer(s: ServerConfig) {
  settings.set((v) => ({ servers: [...v.servers.filter((x) => x.id !== s.id && (x.kind === 'aedo' || x.url !== s.url)), s], activeServer: s.id, onboarded: true }));
  if (s.kind === 'aedo') fresh.set({ id: s.id });
  void refreshServer();
}

function Scanner({ onCode, onClose }: { onCode: (s: string) => void; onClose: () => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let live = true;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!live) return stream.getTracks().forEach((x) => x.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const { default: jsQR } = await import('jsqr');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const look = () => {
          if (!live) return;
          if (v.videoWidth) {
            const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            canvas.width = v.videoWidth * k;
            canvas.height = v.videoHeight * k;
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const r = jsQR(img.data, img.width, img.height);
            if (r && parsePairLink(r.data)) return onCode(r.data);
          }
          timer = setTimeout(look, 160);
        };
        look();
      } catch {
        if (live) setBad(true);
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, []);
  return (
    <Sheet title={t('scan')} onClose={onClose}>
      {bad ? <p className="err">{t('cameraDenied')}</p> : <><div className="camera"><video ref={video} playsInline muted poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" /></div><p className="hint" style={{ textAlign: 'center' }}>{t('scanHint')}</p></>}
    </Sheet>
  );
}

function OtherServer({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [model, setModel] = useState('kokoro');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <Sheet title={t('otherServer')} onClose={onClose}>
      <form
        style={{ display: 'grid', gap: 16 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr('');
          try {
            const u = normalizeUrl(url);
            const s: ServerConfig = { id: `oa-${Date.now().toString(36)}`, name: new URL(u).hostname, kind: 'openai', url: u, token: token.trim() || undefined, model: model.trim(), addedAt: Date.now() };
            await testOpenai(s);
            addServer(s);
            toast(t('connected', { n: s.name }));
            go('/voice');
          } catch (x) {
            setErr(t(`p_${x instanceof ServerError ? x.problem : 'failed'}`));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="hint">{t('otherServerHint')}</p>
        <label className="label">{t('baseUrl')}<input className="field" required inputMode="url" autoCapitalize="none" placeholder="http://192.168.1.20:8880/v1" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
        <label className="label">{t('model')}<input className="field" autoCapitalize="none" value={model} onChange={(e) => setModel(e.target.value)} /></label>
        <label className="label">{t('apiKey')}<input className="field" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></label>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn main" disabled={busy}>{t(busy ? 'connecting' : 'pairBtn')}</button>
      </form>
    </Sheet>
  );
}

const guessOs = () => (/Windows/.test(navigator.userAgent) ? 'windows' : 'unix');

/** On a phone or tablet there is no terminal to paste the command into: a short address to type on the computer is more useful. */
const handheld = () => matchMedia('(hover: none) and (pointer: coarse)').matches;

export function Connect() {
  const t = useT();
  const { query, name } = useRoute();
  const [os, setOs] = useState<'unix' | 'windows'>(guessOs);
  const [link, setLink] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [scan, setScan] = useState(false);
  const [other, setOther] = useState(false);
  const [local, setLocal] = useState<{ url: string; h: Health } | null>(null);
  const tried = useRef('');
  const [ask, setAsk] = useState<{ url: string; code: string; app: boolean } | null>(null);

  const connect = async (url: string, c: string | null) => {
    setBusy(true);
    setErr('');
    try {
      const s = await pair(url, c);
      await (await import('../lib/sync')).relinked(s.id);
      addServer(s);
      toast(t('connected', { n: s.name }));
      go('/', true);
    } catch (e) {
      setErr(t(`p_${e instanceof ServerError ? e.problem : 'unreachable'}`));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (raw: string) => {
    const p = parsePairLink(raw);
    if (p) return connect(p.url, p.code);
    try {
      const url = normalizeUrl(raw);
      if (code.trim()) return await connect(url, code.trim().toUpperCase());
      setBusy(true);
      setErr('');
      await health(url);
      setNeedCode(true);
    } catch (e) {
      setErr(t(`p_${e instanceof ServerError ? e.problem : 'unreachable'}`));
    } finally {
      setBusy(false);
    }
  };

  // Opened from the QR: the link already holds everything needed.
  useEffect(() => {
    const c = query.get('code')?.toUpperCase();
    if (name !== 'pair' || !c || tried.current === c) return;
    tried.current = c;
    const here = normalizeUrl(location.origin + location.pathname);
    const url = query.get('server') ? normalizeUrl(query.get('server')!) : here;
    const app = !isNative && /Android/.test(navigator.userAgent);
    // A link from somewhere else could point to a stranger's computer, so the person decides.
    // On Android the code works only once: better to use it in the app than in the browser.
    if (app || url !== here) setAsk({ url, code: c, app });
    else void connect(url, c);
  }, [name, query.get('code')]);

  useEffect(() => {
    let live = true;
    const here = location.protocol.startsWith('http') ? location.origin + location.pathname.replace(/\/[^/]*$/, '') : '';
    void (async () => {
      for (const url of [here, `http://localhost:${PORT}`]) {
        if (!url || !live) continue;
        // On a phone, "localhost" is the phone itself.
        if (url !== here && /Android|iPhone|iPad/.test(navigator.userAgent)) continue;
        try {
          const h = await health(url, 1500);
          if (live && h.local) return setLocal({ url, h });
        } catch {
          /* nothing there */
        }
      }
    })();
    return () => void (live = false);
  }, []);

  if (ask && name === 'pair') {
    const link = `code=${encodeURIComponent(ask.code)}&server=${encodeURIComponent(ask.url)}`;
    return (
      <div className="scroll">
        <div className="page slim linkto">
          <Lyre size={64} />
          <h1 className="title">{t(ask.app ? 'pairHere' : 'pairAsk')}</h1>
          <p>{t(ask.app ? 'pairHereBody' : 'pairAskBody')}</p>
          <code>{ask.url.replace(/^https?:\/\//, '')}</code>
          {ask.app && <a className="btn main" href={`intent://pair?${link}#Intent;${INTENT};S.browser_fallback_url=${encodeURIComponent(`${SITE}/#android`)};end`}>{t('openInApp')}</a>}
          <button className={ask.app ? 'btn' : 'btn main'} disabled={busy} onClick={() => void connect(ask.url, ask.code)}>{t(busy ? 'connecting' : ask.app ? 'stayInBrowser' : 'pairBtn')}</button>
          {err && <p className="err" role="alert">{err}</p>}
          {ask.app ? <a href={APK}>{t('getApp')}</a> : <button className="btn quiet" onClick={() => go('/')}>{t('cancel')}</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="scroll">
      <div className="page slim">
        <IconButton icon="back" label={t('back')} onClick={() => go('/voice')} style={{ marginInlineStart: -10 }} />
        <h1 className="title" style={{ fontSize: 34, margin: '10px 0 10px' }}>{t('connectTitle')}</h1>
        <p style={{ color: 'var(--ink-2)', fontSize: 16.5, maxWidth: '58ch' }}>{t('connectBody')}</p>
        {name === 'pair' && busy && <p className="alert" style={{ marginTop: 20 }}><span className="spin" />{t('connecting')}</p>}
        {local && (
          <div className="alert" style={{ marginTop: 22, padding: 16 }}>
            <Icon name="server" />
            <span><b>{t('localFound')}</b><br />{local.h.name}</span>
            <button className="btn main" disabled={busy} onClick={() => void connect(local.url, null)}>{t('localConnect')}</button>
          </div>
        )}
        <ol className="steps">
          <li>
            <h2 className="title">1. {t('step1')}</h2>
            <p className="hint">{t(handheld() ? 'step1m' : 'step1b')}</p>
            {handheld() && !BETA ? <Command code={SITE.replace(/^https:\/\//, '')} /> : (
              <>
                <div style={{ maxWidth: 260 }}><Segmented label={t('step1')} value={os} onChange={setOs} options={[{ value: 'unix', label: 'Linux · Mac' }, { value: 'windows', label: 'Windows' }]} /></div>
                <Command code={INSTALL[os]} />
              </>
            )}
            <a href={`${SITE}/${uiLang() === 'es' ? 'es/guia' : 'guide'}/`} target="_blank" rel="noopener">{t('guide')}</a>
          </li>
          <li>
            <h2 className="title">2. {t('step2')}</h2>
            <p className="hint">{t('step2b')}</p>
            {'mediaDevices' in navigator && <button className="btn main" style={{ justifySelf: 'start' }} onClick={() => setScan(true)}><Icon name="scan" />{t('scan')}</button>}
            <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => { e.preventDefault(); void submit(link); }}>
              <div className="row">
                <input id="pair-link" className="field" required inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={t('pairPlaceholder')} aria-label={t('pairPlaceholder')} value={link} onChange={(e) => { setLink(e.target.value); setErr(''); }} />
                {!needCode && <button className="btn" style={{ minHeight: 44 }} disabled={busy}>{t(busy ? 'connecting' : 'pairBtn')}</button>}
              </div>
              {needCode && (
                <>
                  <label className="label">{t('code')}<input className="field codefield" autoFocus maxLength={9} autoCapitalize="characters" autoCorrect="off" autoComplete="one-time-code" placeholder="ABCD-EFGH" value={code} onChange={(e) => setCode(e.target.value)} /><small>{t('codeHint')}</small></label>
                  <button className="btn main" disabled={busy || code.replace(/\W/g, '').length < 8}>{t(busy ? 'connecting' : 'pairBtn')}</button>
                </>
              )}
              {err && <p className="err" role="alert">{err}</p>}
            </form>
          </li>
        </ol>
        <div className="row wrap" style={{ marginTop: 36 }}>
          <button className="btn quiet" onClick={() => setOther(true)}>{t('otherServer')}</button>
          <button className="btn quiet" onClick={() => { settings.set({ onboarded: true }); go('/'); }}>{t('skipServer')}</button>
        </div>
      </div>
      {scan && <Scanner onClose={() => setScan(false)} onCode={(c) => { setScan(false); setLink(c); void submit(c); }} />}
      {other && <OtherServer onClose={() => setOther(false)} />}
    </div>
  );
}
