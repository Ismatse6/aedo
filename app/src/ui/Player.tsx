import { useEffect, useMemo, useRef, useState } from 'react';
import { duration, langName, uiLang, useT } from '../lib/i18n';
import { CPS, goTo, locate, play, player, progressAt, setRate, setSleep, step, stepBlock, toggle, toned } from '../lib/player';
import { pageAt, pagesOf } from '../lib/pages';
import { segmentBlocks } from '../lib/segment';
import { settings, useSettings } from '../lib/settings';
import { status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { Block, DocMeta, Segment } from '../lib/types';
import { Icon, Lyre } from './icons';
import { IconButton, MenuButton, Slider, Sheet } from './kit';
import { go } from './router';
import { speakerOf } from '../lib/cast';
import { Characters, nameOf, useCasting, useCasts, WhoSpeaks } from './Cast';
import { VoicePicker } from './VoicePicker';

const RATES = [0.8, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5];
export const rateText = (r: number) => `${new Intl.NumberFormat(uiLang(), { maximumFractionDigits: 2 }).format(r)}×`;

function Speed() {
  const t = useT();
  const rate = useSettings((s) => s.rate);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="pill" aria-label={`${t('speed')}: ${rateText(rate)}`} title={t('speed')} aria-expanded={open} onClick={() => setOpen(true)}>{rateText(rate)}</button>
      {open && (
        <Sheet title={`${t('speed')} ${rateText(rate)}`} onClose={() => setOpen(false)}>
          <div className="row">
            <IconButton icon="left" label={`−${rateText(0.05)}`} onClick={() => setRate(rate - 0.05)} />
            <Slider label={t('speed')} text={rateText(rate)} min={0.5} max={3} step={0.05} value={rate} onChange={setRate} />
            <IconButton icon="right" label={`+${rateText(0.05)}`} onClick={() => setRate(rate + 0.05)} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            {RATES.map((r) => (
              <button key={r} className={`btn ${r === rate ? 'main' : ''}`} aria-pressed={r === rate} onClick={() => setRate(r)}>{rateText(r)}</button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}

function Sleep() {
  const t = useT();
  const sleep = useStore(player, (s) => s.sleep);
  const many = useStore(player, (s) => (s.content?.chapters.length ?? 0) > 1);
  const [, tick] = useState(0);
  useEffect(() => {
    if (typeof sleep !== 'number') return;
    const id = setInterval(() => tick((n) => n + 1), 20000);
    return () => clearInterval(id);
  }, [sleep]);
  const left = typeof sleep === 'number' ? Math.max(1, Math.ceil((sleep - Date.now()) / 60000)) : 0;
  return (
    <MenuButton
      className={sleep ? 'pill' : 'ib'}
      label={sleep === 'chapter' ? t('sleepChapter') : left ? t('sleepLeft', { t: t('min', { n: left }) }) : t('sleep')}
      items={[
        { label: t('sleepOff'), checked: sleep === null, run: () => setSleep(null) },
        ...[10, 20, 30, 45, 60].map((n) => ({ label: t('sleepMin', { n }), checked: false, run: () => setSleep(n) })),
        ...(many ? [{ label: t('sleepChapter'), checked: sleep === 'chapter', run: () => setSleep('chapter') }] : []),
      ]}
    >
      {sleep ? <span className="row" style={{ gap: 5 }}><Icon name="moon" size={17} />{left ? `${left}′` : ''}</span> : <Icon name="moon" />}
    </MenuButton>
  );
}

const THUMB = 16;

/**
 * The finger on the bar, followed here from start to end. Browsers give up a slider as soon as the finger strays up or
 * down, which on a phone is nearly always, and then the needle goes back without a word.
 */
function slide(rail: HTMLElement, held: { current: boolean }, move: (f: number | null) => void, done: (f: number | null) => void) {
  const input = rail.querySelector('input')!;
  let g: { id: number; x: number; y: number; off: number; f: number | null; side: number; up: number } | null = null;
  const at = (x: number) => {
    const r = input.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - r.left - THUMB / 2) / (r.width - THUMB)));
  };
  const down = (e: PointerEvent) => {
    if (g || e.button) return;
    // Taking the needle by its edge does not move it; touching anywhere else on the bar does.
    const r = input.getBoundingClientRect();
    const off = e.clientX - (r.left + THUMB / 2 + Number(input.value) * (r.width - THUMB));
    const taken = Math.abs(off) <= THUMB;
    g = { id: e.pointerId, x: e.clientX, y: e.clientY, off: taken ? off : 0, f: taken ? null : at(e.clientX), side: 0, up: 0 };
    held.current = true;
    e.preventDefault();
    input.focus({ preventScroll: true });
    if (g.f !== null) move(g.f);
  };
  const drag = (e: PointerEvent) => {
    if (e.pointerId !== g?.id) return;
    g.side = Math.max(g.side, Math.abs(e.clientX - g.x));
    g.up = Math.max(g.up, Math.abs(e.clientY - g.y));
    if (g.f === null && g.side < 3) return;
    g.f = at(e.clientX - g.off);
    move(g.f);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== g?.id) return;
    if (e.type === 'pointerup') drag(e);
    // Going straight up from the edge of the screen is the gesture to leave the app, not a jump.
    const { f, side, up } = g;
    g = null;
    held.current = false;
    done(up > 40 && side < 12 ? null : f);
  };
  // The control of the browser stays out of it, and is still there for the keyboard and for screen readers.
  const mine = (e: Event) => e.cancelable && e.preventDefault();
  rail.addEventListener('pointerdown', down);
  rail.addEventListener('touchstart', mine, { passive: false });
  rail.addEventListener('mousedown', mine);
  addEventListener('pointermove', drag);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
  return () => {
    held.current = false;
    rail.removeEventListener('pointerdown', down);
    rail.removeEventListener('touchstart', mine);
    rail.removeEventListener('mousedown', mine);
    removeEventListener('pointermove', drag);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
  };
}

/** The characters, next to the voice. A ring around it says how their analysis is going. */
function CastButton({ d, speaker, voice, open }: { d: DocMeta; speaker?: string; voice?: string; open: () => void }) {
  const t = useT();
  const now = useCasting(d);
  const busy = !!now && !now.bad;
  const label = [t('castTitle'), speaker && t('castNow', { n: speaker }), now?.text].filter(Boolean).join('. ');
  return (
    <button className="voicebtn castbtn" aria-label={label} title={label} onClick={open}>
      <span className="mask">
        {busy && (
          <svg className={now.share === undefined ? 'ring idle' : 'ring'} viewBox="0 0 40 40" aria-hidden="true">
            <circle cx="20" cy="20" r="18" />
            <circle cx="20" cy="20" r="18" pathLength="100" strokeDasharray={`${Math.max(4, (now.share ?? 0.25) * 100)} 100`} />
          </svg>
        )}
        <Icon name="cast" size={23} />
      </span>
      {(speaker || busy) && (
        <span className="who">
          <b>{speaker ?? t('castTitle')}</b>
          <small>{speaker ? voice : now?.share === undefined ? '…' : t('percent', { n: Math.floor(now.share * 100) })}</small>
        </span>
      )}
    </button>
  );
}

export function PlayerBar() {
  const t = useT();
  const s = useStore(player, (x) => x);
  const rate = useSettings((x) => x.rate);
  const [drag, setDrag] = useState<number | null>(null);
  const [voices, setVoices] = useState(false);
  const [asked, ask] = useState<{ chapter: number; seg: Segment } | null>(null);
  const [roles, setRoles] = useState(false);
  const casts = useStore(status, (x) => x.cast);
  const { can } = useCasts(s.doc);
  const { doc, content, chapter, segments, index, playing, waiting, problem, voice, ended } = s;

  const ticks = useMemo(
    () => (doc && content && content.chapters.length > 1 && content.chapters.length <= 24 ? doc.chapterOffsets.slice(1).map((o) => (o / doc.chars) * 100) : []),
    [doc?.id, content],
  );
  // Dragging only moves the needle; the voice jumps once it is released.
  const rail = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const release = useRef((_: number | null) => {});
  release.current = (f) => {
    setDrag(null);
    if (f === null || !doc || !content) return;
    const p = locate(doc, content, f);
    goTo(p.chapter, p.segment);
  };
  useEffect(() => {
    if (drag === null || held.current) return;
    // With the keyboard nothing is released: it goes after a moment.
    const id = setTimeout(() => release.current(drag), 280);
    return () => clearTimeout(id);
  }, [drag]);
  const open = !!doc && !!content;
  useEffect(() => (rail.current ? slide(rail.current, held, setDrag, (f) => release.current(f)) : undefined), [open]);

  if (!doc || !content) return null;
  const now = ended ? 1 : progressAt(doc, content, chapter, segments[index]);
  const f = drag ?? now;
  const total = doc.chars / CPS / rate;
  const to = drag !== null ? locate(doc, content, drag) : null;
  const label = to ? content.chapters[to.chapter].title : '';
  const pages = pagesOf(doc, content);
  const page = pages && (ended && !to ? pages : pageAt(doc, content, to?.chapter ?? chapter, to ? segmentBlocks(content.chapters[to.chapter].blocks, doc.lang)[to.segment] : segments[index]));
  // A character is speaking, and not whoever tells it.
  const said = content.cast && voice?.source !== 'device' ? segments[index]?.said : undefined;
  const speaker = said?.turn !== undefined && said.who !== undefined ? nameOf(content.cast!, speakerOf(content.cast!, segments[index]), t) : undefined;
  const its = content.cast && voice && segments[index] ? toned(segments[index], voice).id : undefined;
  const itsVoice = its && its !== voice?.id ? casts?.find((v) => v.id === its)?.name : voice?.name;
  const percent = t('percent', { n: Math.round(f * 100) });
  return (
    <footer className="player" aria-label={t('voice')}>
      {problem && (
        <div className="alert" role="alert">
          <span>{problem === 'no-voice' ? t('noVoiceYet') : t(`p_${problem}`)}</span>
          {problem === 'no-voice' || problem === 'auth' || problem === 'mixed' ? (
            <button className="btn main small" onClick={() => go('/connect')}>{t('connect')}</button>
          ) : (
            <button className="btn main small" onClick={() => void play()}>{t('retry')}</button>
          )}
        </div>
      )}
      <div className="track">
        <span className="at">{page && <b>{t('page', { n: page, t: pages })}</b>}<span>{percent}</span></span>
        <div className="rail" ref={rail}>
          <Slider label={label || doc.title} text={page ? `${t('page', { n: page, t: pages! })}, ${percent}` : percent} min={0} max={1} step={0.001} value={f} onChange={setDrag} />
          {ticks.map((x, i) => Math.abs(x - f * 100) > 3 && <i key={i} style={{ left: `${x}%` }} />)}
        </div>
        <span className="left">{ended ? t('finishedLabel') : total * (1 - f) < 30 ? '< 1 min' : `−${duration(total * (1 - f), t)}`}</span>
      </div>
      <div className="ctl">
        <div className="voices2">
          <button className="voicebtn" aria-label={t('chooseVoice')} title={t('chooseVoice')} onClick={() => setVoices(true)}>
            <Lyre size={30} live={playing && !waiting} />
            <span>
              <b>{voice?.name ?? t('chooseVoice')}</b>
              <small>{waiting ? t('generating') : voice ? (voice.source === 'device' ? t(s.standIn ? 'standIn' : 'deviceVoices') : voice.lang && voice.lang !== 'multi' ? langName(voice.lang) : langName(doc.lang)) : ''}</small>
            </span>
          </button>
          {can && <CastButton d={doc} speaker={speaker} voice={itsVoice} open={() => setRoles(true)} />}
        </div>
        <div className="mid">
          <IconButton className="para" icon="back2" label={t('prevPara')} onClick={() => stepBlock(-1)} />
          <IconButton icon="prev" label={t('prevSentence')} onClick={() => void step(-1)} />
          <button className={`playbtn ${waiting ? 'wait' : ''}`} aria-label={t(playing ? 'pause' : 'play')} onClick={toggle}>
            <Icon name={playing ? 'pause' : 'play'} size={27} />
          </button>
          <IconButton icon="next" label={t('nextSentence')} onClick={() => void step(1)} />
          <IconButton className="para" icon="fwd2" label={t('nextPara')} onClick={() => stepBlock(1)} />
        </div>
        <div className="right">
          <Speed />
          <Sleep />
        </div>
      </div>
      {asked && <WhoSpeaks d={doc} {...asked} quote={turnText(content.chapters[asked.chapter]?.blocks[asked.seg.block], asked.seg)} onClose={() => ask(null)} all={() => { ask(null); setRoles(true); }} />}
      {roles && <Characters d={doc} onClose={() => setRoles(false)} speaking={speaker ? { name: speaker, fix: () => { setRoles(false); ask({ chapter, seg: segments[index] }); } } : undefined} />}
      {voices && <VoicePicker lang={doc.lang} onClose={() => setVoices(false)} />}
    </footer>
  );
}

/** All that is said in the same turn as a sentence. */
export const turnText = (b: Block | undefined, s: Segment) => (b?.talk ?? []).filter((x) => x.turn === s.said?.turn).map((x) => b!.text.slice(x.from, x.to).trim()).join(' … ').replace(/^[—―–-]\s*/, '').slice(0, 300);

export const bumpRate = (d: number) => setRate(settings.get().rate + d);
