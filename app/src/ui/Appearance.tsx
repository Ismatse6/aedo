import { useRef, useState, type ReactNode } from 'react';
import { useT, type Key, type T } from '../lib/i18n';
import { toast } from '../lib/library';
import { lookOf, looksOf, realTone, settings, useSettings, type Settings, type Tone } from '../lib/settings';
import { BadTheme, color, fetchTheme, readTheme, sideOf, varsOf, writeTheme, type Look, type Real, type Side } from '../lib/themes';
import { Icon } from './icons';
import { copyText, Segmented, Sheet, Slider, Switch } from './kit';

const TONES: Tone[] = ['system', 'light', 'papyrus', 'dark', 'night'];
const REAL: Real[] = ['light', 'papyrus', 'dark', 'night'];

/** Those with a name of their own, like Nord, keep it in every language. */
export const lookName = (l: Look, t: T) => (['aegean', 'olive', 'ink'].includes(l.id) ? t(`look_${l.id}` as Key) : l.name || t('myLook'));

function Swatch({ look, tone }: { look: Look; tone: Real }) {
  const v = varsOf(look, tone);
  return <span className="swatch" style={{ background: v['--bg'], color: v['--ink'] }}>Aa<i style={{ background: `linear-gradient(to right, ${v['--saffron']} 62%, ${v['--saffron-2']} 62%)` }} /><u style={{ background: v['--wine'] }} /></span>;
}

export function ThemePicker() {
  const t = useT();
  const s = useSettings((x) => x);
  const now = lookOf(s);
  const real = realTone(s.theme);
  const own = s.looks.includes(now);
  const [making, setMaking] = useState<Look | 'new' | null>(null);
  const bg = (tone: Real) => sideOf(now, tone).bg;
  const drop = () => {
    const before = { looks: s.looks, look: s.look };
    settings.set({ looks: s.looks.filter((l) => l !== now), look: 'aedo' });
    toast(t('lookGone', { t: lookName(now, t) }), 'info', { label: t('undo'), run: () => settings.set(before) });
  };
  return (
    <>
      <span id="looks" className="over">{t('looks')}</span>
      <div className="looks" role="radiogroup" aria-labelledby="looks">
        {looksOf(s).map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={l === now} onClick={() => settings.set({ look: l.id })}><Swatch look={l} tone={real} /><b>{lookName(l, t)}</b></button>
        ))}
        <button type="button" onClick={() => setMaking('new')}><span className="swatch plus"><Icon name="plus" /></span><b>{t('addLook')}</b></button>
      </div>
      {own && (
        <div className="row wrap">
          <button className="btn small" onClick={() => setMaking(now)}><Icon name="pencil" size={17} />{t('edit')}</button>
          <button className="btn small" onClick={() => void copyText(writeTheme(now)).then((ok) => ok && toast(t('lookCopied')))}><Icon name="copy" size={17} />{t('copyLook')}</button>
          <button className="btn small quiet danger" onClick={drop}>{t('del')}</button>
        </div>
      )}
      <span id="tones" className="over">{t('tone')}</span>
      <div className="themes" role="radiogroup" aria-labelledby="tones">
        {TONES.map((x) => (
          <button key={x} role="radio" aria-checked={x === s.theme} onClick={() => settings.set({ theme: x })}>
            <i style={x === 'system' ? { background: `linear-gradient(115deg, ${bg('light')} 50%, ${bg('dark')} 50%)`, color: varsOf(now, 'light')['--wine'] } : { background: bg(x), color: varsOf(now, x)['--ink'] }}>Aa</i>
            {t(`t_${x}` as Key)}
          </button>
        ))}
      </div>
      {making && <LookSheet look={making === 'new' ? null : making} onClose={() => setMaking(null)} />}
    </>
  );
}

/** Puts it on. One that only has a night would be seen by day in colours that nobody chose, so the tone goes with it. */
function wear(l: Look) {
  settings.set((s) => {
    const real = realTone(s.theme);
    const night = real === 'dark' || real === 'night';
    return { looks: s.looks.some((x) => x.id === l.id) ? s.looks.map((x) => (x.id === l.id ? l : x)) : [...s.looks, l], look: l.id, ...(night && !l.dark && { theme: 'light' as const }), ...(!night && !l.light && { theme: 'dark' as const }) };
  });
}
const newLook = () => `own-${Date.now().toString(36)}`;
const PARTS = ['bg', 'ink', 'accent', 'mark'] as const;

function LookSheet({ look, onClose }: { look: Look | null; onClose: () => void }) {
  const t = useT();
  const [way, setWay] = useState<'make' | 'bring'>('make');
  return (
    <Sheet title={t(look ? 'editLook' : 'addLookTitle')} calm onClose={onClose}>
      {!look && <Segmented label={t('addLookTitle')} value={way} onChange={setWay} options={[{ value: 'make', label: t('makeLook') }, { value: 'bring', label: t('bringLook') }]} />}
      {way === 'make' ? <Make look={look} onClose={onClose} /> : <Bring onClose={onClose} />}
    </Sheet>
  );
}

function Make({ look, onClose }: { look: Look | null; onClose: () => void }) {
  const t = useT();
  const [night, setNight] = useState(() => (look ? !look.light : ['dark', 'night'].includes(realTone(settings.get().theme))));
  // A new one begins with the colours of the theme that is on.
  const [l, setL] = useState<Look>(() => {
    if (look) return look;
    const k = night ? 'dark' : 'light';
    return { id: newLook(), name: '', [k]: { ...sideOf(lookOf(settings.get()), k) } };
  });
  const k = night ? 'dark' : 'light';
  const other = night ? 'light' : 'dark';
  const now = sideOf(l, k);
  const set = (part: keyof Side, v: string) => setL({ ...l, [k]: { ...now, [part]: v } });
  return (
    <form style={{ display: 'grid', gap: 18 }} onSubmit={(e) => { e.preventDefault(); wear({ ...l, name: l.name.trim() || t('myLook') }); onClose(); }}>
      <label className="label">{t('lookName')}<input className="field" maxLength={40} placeholder={t('myLook')} value={l.name} onChange={(e) => setL({ ...l, name: e.target.value })} /></label>
      <Segmented label={t('tone')} value={k} onChange={(v) => setNight(v === 'dark')} options={[{ value: 'light', label: t('byDay') }, { value: 'dark', label: t('byNight') }]} />
      <div className="inks">
        {PARTS.map((p) => <label key={p}><input type="color" value={color(now[p]) ?? '#ffc94d'} onChange={(e) => set(p, e.target.value)} />{t(`c_${p}`)}</label>)}
      </div>
      {!l[k] ? <p className="hint">{t('byItself')}</p> : l[other] && <button type="button" className="linkish" onClick={() => setL({ ...l, [k]: undefined })}>{t('makeItself')}</button>}
      <div className="tones">{REAL.map((x) => <div key={x}><Swatch look={l} tone={x} /><small>{t(`t_${x}`)}</small></div>)}</div>
      <p className="hint">{t('legibleHint')}</p>
      <div className="row end"><button className="btn main">{t('save')}</button></div>
    </form>
  );
}

function Bring({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const bring = async (get: () => Promise<Omit<Look, 'id'>>) => {
    setBusy(true);
    setBad(false);
    try {
      const l = await get();
      wear({ ...l, id: newLook(), name: l.name || t('myLook') });
      onClose();
    } catch (e) {
      if (!(e instanceof BadTheme)) console.error(e);
      setBad(true);
      setBusy(false);
    }
  };
  return (
    <form style={{ display: 'grid', gap: 16 }} onSubmit={(e) => { e.preventDefault(); void bring(async () => (/^\s*https?:\/\/\S+\s*$/.test(text) ? fetchTheme(text) : readTheme(text))); }}>
      <p className="hint">{t('bringHint')}</p>
      <textarea className="field pasted" required spellCheck={false} autoCapitalize="none" aria-label={t('bringLook')} placeholder={t('bringPlaceholder')} value={text} onChange={(e) => { setText(e.target.value); setBad(false); }} />
      {bad && <p className="err" role="alert">{t('badLook')}</p>}
      <div className="row end wrap">
        <button type="button" className="btn" disabled={busy} onClick={() => file.current!.click()}><Icon name="file" size={19} />{t('bringFile')}</button>
        <button className="btn main" disabled={busy || !text.trim()}>{t('bringGo')}</button>
      </div>
      <input ref={file} type="file" hidden onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) void bring(async () => readTheme(await f.text(), f.name.replace(/\.\w+$/, '').replace(/^colors$/, '')));
      }} />
    </form>
  );
}

/** How the page of a book looks. */
export function PageLook() {
  const t = useT();
  const s = useSettings((x) => x);
  return (
    <>
      <div className="setrow stack">
        <span>{t('font')}</span>
        <Segmented label={t('font')} value={s.font} onChange={(font) => settings.set({ font })} options={[{ value: 'serif', label: t('f_serif') }, { value: 'sans', label: t('f_sans') }, { value: 'system', label: t('f_system') }]} />
      </div>
      <div className="setrow">
        <span style={{ width: 110 }}>{t('size')}</span>
        <Slider label={t('size')} text={`${s.fontSize} px`} min={14} max={34} step={1} value={s.fontSize} onChange={(fontSize) => settings.set({ fontSize })} />
      </div>
      <div className="setrow">
        <span style={{ width: 110 }}>{t('spacing')}</span>
        <Slider label={t('spacing')} text={String(s.lineHeight)} min={1.3} max={2.2} step={0.05} value={s.lineHeight} onChange={(lineHeight) => settings.set({ lineHeight })} />
      </div>
      <div className="setrow stack">
        <span>{t('width')}</span>
        <Segmented label={t('width')} value={s.width} onChange={(width) => settings.set({ width })} options={[{ value: 'narrow', label: t('w_narrow') }, { value: 'normal', label: t('w_normal') }, { value: 'wide', label: t('w_wide') }]} />
      </div>
      <Switch label={t('justify')} checked={s.justify} onChange={(justify) => settings.set({ justify })} />
    </>
  );
}

export function Listening() {
  const t = useT();
  const s = useSettings((x) => x);
  return (
    <>
      <Switch label={t('highlightWords')} checked={s.highlightWords} onChange={(highlightWords) => settings.set({ highlightWords })} />
      <Switch label={t('autoScroll')} checked={s.autoScroll} onChange={(autoScroll) => settings.set({ autoScroll })} />
      <label className="setrow">
        {t('onResume')}
        <select className="field fit" value={s.onResume} onChange={(e) => settings.set({ onResume: e.target.value as Settings['onResume'] })}>
          {(['back', 'exact', 'sentence', 'block'] as const).map((v) => <option key={v} value={v}>{t(`rs_${v}`)}</option>)}
        </select>
      </label>
      {s.onResume === 'back' && (
        <div>
          <div className="row"><span className="grow">{t('backSeconds')}</span><span className="hint">{t('secs', { n: s.backSeconds })}</span></div>
          <Slider label={t('backSeconds')} text={t('secs', { n: s.backSeconds })} min={1} max={60} step={1} value={s.backSeconds} onChange={(backSeconds) => settings.set({ backSeconds })} />
        </div>
      )}
    </>
  );
}

export function Appearance({ onClose, children }: { onClose: () => void; children?: ReactNode }) {
  const t = useT();
  return (
    <Sheet title={t('appearance')} onClose={onClose}>
      <ThemePicker />
      <PageLook />
      <div><Listening /></div>
      {children}
    </Sheet>
  );
}
