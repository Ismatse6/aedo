import { castKey, changed } from '../lib/cast';
import { useEffect, useMemo, useState } from 'react';
import { bytes, duration, t as tr, useT, type Key } from '../lib/i18n';
import { library } from '../lib/library';
import { chapterParts, download, offline, removeDownload, retry, savedChapters, stopDownload, stretch, voiceFor } from '../lib/offline';
import { CPS } from '../lib/player';
import { useForecast } from '../lib/plan';
import { useSettings } from '../lib/settings';
import { originalOf } from '../lib/shared';
import { sameVoice, status } from '../lib/speech';
import { useStore } from '../lib/store';
import { contentOf, faceOf, isTurned, shownIn } from '../lib/tongue';
import type { DocContent, DocMeta } from '../lib/types';
import { Estimate } from './Card';
import { Icon } from './icons';
import { Segmented, Sheet, Slider } from './kit';
import { go } from './router';

/** What an hour of voice weighs, until there is some of this book to measure. */
const BYTES_PER_SECOND = 8000;

/** How the download of a document is going, in a few words. Null when there is nothing to say. */
export function useSaving(d: DocMeta): string | null {
  const t = useT();
  const job = useStore(offline, (s) => s.jobs[d.id]);
  if (d.saved?.why) return t('savingStopped');
  if (!job) return null;
  return t(job.state === 'translating' ? 'savingTurns' : job.state === 'casting' ? 'savingCasts' : job.state === 'making' ? 'saving' : job.state === 'paused' ? 'savingPaused' : job.state === 'queued' ? 'savingQueued' : 'savingWaits', { p: Math.floor(job.p * 100) });
}

function State({ d }: { d: DocMeta }) {
  const t = useT();
  const s = d.saved!;
  const job = useStore(offline, (x) => x.jobs[d.id]);
  const rate = useSettings((x) => x.rate);
  const text = useSaving(d);
  const batch = useStore(status, (x) => x.info?.batch);
  const here = s.have > 0 && t('savedAmount', { t: duration(s.seconds / rate, t), v: bytes(s.size) });
  return (
    <section className="saving">
      <div className="row">
        <Icon name={s.done ? 'check' : 'download'} size={22} />
        <div className="grow">
          <b role="status">{s.done ? t('savedHere') : text}</b>
          <p className="hint">{s.why ? s.detail || t((s.why === 'storage' ? 'noRoom' : `p_${s.why}`) as Key) : [here, job?.left && t('left', { t: duration(job.left, t) })].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {!s.done && <div className="meter"><i style={{ width: `${Math.max(2, (100 * s.have) / Math.max(1, s.total))}%` }} /></div>}
      {job?.state === 'paused' && <p className="hint">{t('savingPausedHint')}</p>}
      {job && job.state !== 'waiting' && job.state !== 'paused' && <p className="hint">{t(batch ? 'savingAlone' : 'savingAwake')}</p>}
      {job?.state === 'waiting' && <p className="hint">{t('savingWaitsHint')}</p>}
      <div className="row wrap">
        {s.why && <button className="btn small main" onClick={() => void retry(d.id)}>{t('retry')}</button>}
        {!s.done && <button className="btn small" onClick={() => void stopDownload(d.id)}>{t('stopSaving')}</button>}
        {s.have > 0 && <button className="btn small quiet danger" onClick={() => void removeDownload(d.id)}>{t('removeSaved')}</button>}
      </div>
    </section>
  );
}

type Mode = 'hours' | 'chapters' | 'all';

function Choose({ d, c }: { d: DocMeta; c: DocContent }) {
  const t = useT();
  const rate = useSettings((s) => s.rate);
  const st = useStore(status, (s) => s);
  const voice = useMemo(() => voiceFor(d), [d.lang, d.voice, st]);
  const left = ((1 - (d.finishedAt ? 0 : d.progress)) * d.chars) / CPS / rate / 3600;
  const step = left > 12 ? 1 : 0.5;
  const max = Math.ceil(left / step) * step;
  const modes: Mode[] = [...(left > 0.75 ? (['hours'] as const) : []), ...(c.chapters.length > 1 ? (['chapters'] as const) : []), 'all'];
  const [mode, setMode] = useState<Mode>(modes[0]);
  const [hours, setHours] = useState(Math.min(max, 3));
  const [picked, pick] = useState<number[]>([]);
  const [have, setHave] = useState<number[]>([]);
  const done = !!d.saved?.done;
  useEffect(() => void savedChapters(d).then(setHave), [done, d.saved?.voice.id]);

  const size = (i: number) => (d.chapterOffsets[i + 1] ?? d.chars) - d.chapterOffsets[i];
  const name = (i: number) => c.chapters[i].title || (i === 0 ? t('start') : t('chapter', { n: i + 1 }));
  const some = useMemo(() => stretch(d, c, hours * 3600 * rate), [d.id, d.position, c, hours, rate]);
  const chars = mode === 'all' ? d.chars : mode === 'chapters' ? picked.reduce((n, i) => n + size(i), 0) : Math.min(hours, left) * 3600 * rate * CPS;
  // With another kind of server, or an older one, the phone asks for each sentence and there is nothing to foresee.
  const plan = useForecast(voice && st.info?.batch && chars ? `voice?engine=${encodeURIComponent(voice.engine)}` : null);
  const raw = useMemo(() => (isTurned(d) ? c.chapters.reduce((n, x) => n + x.blocks.reduce((m, b) => m + (b.raw ? b.text.length : 0), 0), 0) : 0), [c, d.tongue]);
  const turn = useForecast(raw ? `translate?lang=${encodeURIComponent(d.tongue!.to)}` : null, d.tongue?.how);
  const perSecond = d.saved && d.saved.seconds > 600 ? d.saved.size / d.saved.seconds : BYTES_PER_SECOND;
  const weight = (chars / CPS) * perSecond;
  const [room, setRoom] = useState(Infinity);
  useEffect(() => void navigator.storage?.estimate?.().then((e) => e.quota && setRoom(e.quota - (e.usage ?? 0)), () => {}), []);

  if (!voice) return st.state === 'none' ? <button className="choice" onClick={() => go('/connect')}><Icon name="server" size={24} /><span><b>{t('connect')}</b><small>{t('saveNeeds')}</small></span></button> : <p className="hint">{t('saveNeeds')}</p>;
  const other = d.saved && !(sameVoice(d.saved.voice, voice) && d.saved.to === shownIn(d));
  const start = () => {
    void download(d.id, mode === 'hours' ? some.parts : chapterParts(mode === 'chapters' ? picked : c.chapters.map((_, i) => i)), voice, c);
    pick([]);
    // Its printed pages may still be only on the server.
    if (d.hasOriginal) void originalOf(d).catch(() => {});
  };
  const asked = (i: number) => !!d.saved && !d.saved.done && d.saved.parts[i]?.[0] === 0 && d.saved.parts[i][1] === Infinity;
  const free = c.chapters.map((_, i) => i).filter((i) => other || !(have[i] >= 1 || asked(i)));
  return (
    <section className="facet">
      {d.saved && <h3>{t('saveMore')}</h3>}
      {modes.length > 1 && <Segmented label={t('howMuch')} value={mode} onChange={setMode} options={modes.map((value) => ({ value, label: t(value === 'hours' ? 'byHours' : value === 'chapters' ? 'byChapters' : 'wholeBook') }))} />}
      {mode === 'hours' && (
        <div className="hours">
          <p><b className="title">{hours >= left ? duration(left * 3600, t) : duration(hours * 3600, t)}</b></p>
          <Slider label={t('howMuch')} text={duration(Math.min(hours, left) * 3600, t)} min={step} max={max} step={step} value={hours} onChange={setHours} />
          <p className="hint">{hours >= left ? t('untilEnd') : c.chapters.length > 1 ? t('untilChapter', { c: name(some.last) }) : t('fromHere')}</p>
        </div>
      )}
      {mode === 'chapters' && (
        <>
          {free.length > 1 && <button className="linkish" onClick={() => pick(picked.length === free.length ? [] : free)}>{t(picked.length === free.length ? 'chooseNone' : 'chooseAll')}</button>}
          <ul className="pick">
            {c.chapters.map((_, i) => {
              const ready = !free.includes(i);
              return (
                <li key={i}>
                  <label className={ready ? 'ready' : undefined}>
                    <input type="checkbox" checked={ready || picked.includes(i)} disabled={ready} onChange={() => pick(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i])} />
                    <span>{name(i)}</span>
                    <small>{ready ? t(have[i] >= 1 ? 'savedHere' : 'askedFor') : duration(size(i) / CPS / rate, t)}</small>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <p className="hint">{[mode !== 'hours' && chars > 0 && t('about', { t: duration(chars / CPS / rate, t) }), chars > 0 && t('weighs', { v: bytes(weight) }), t('withVoice', { v: voice.name })].filter(Boolean).join(' · ')}</p>
      {other && d.saved!.have > 0 && <p className="hint">{t('replaces', { v: d.saved!.voice.name })}</p>}
      {weight > room && <p className="err">{t('noRoom')}</p>}
      {plan && chars > 0 && <Estimate f={plan} units={chars / CPS} more={turn && raw ? turn.time(raw) : 0} />}
      {raw > 0 && <p className="hint">{t('saveTurns')}</p>}
      {st.state === 'offline' && <p className="hint">{t('saveLater')}</p>}
      {st.state === 'online' && !st.info?.batch && <p className="hint">{t(st.info ? 'oldServer' : 'savingAwake')}</p>}
      <div className="row sticky">
        <button className="btn main grow" disabled={!chars} onClick={start}><Icon name="download" size={19} />{t('download')}</button>
      </div>
    </section>
  );
}

/** Takes the audio of a book to the phone: all of it, some chapters or the hours of a trip. */
export function Download({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const d = useStore(library, (s) => s.docs.find((x) => x.id === id));
  const [c, setC] = useState<DocContent | null>(null);
  const [whole, setWhole] = useState(false);
  const shown = d && shownIn(d);
  // Its sentences change when its characters are known.
  const cast = useStore(changed, (s) => (s.cast?.key === castKey(id, shown) ? s.cast : null));
  useEffect(() => void (d && contentOf(d).then((x) => setC(x ?? null))), [id, shown, cast]);
  const done = !!d?.saved?.done;
  useEffect(() => void (d && savedChapters(d).then((l) => setWhole(l.length > 0 && l.every((n) => n >= 1)))), [done, shown]);
  if (!d) return null;
  return (
    <Sheet wide calm title={t('downloadAudio')} onClose={onClose}>
      <p className="hint">{t('downloadHint')}</p>
      {d.saved && <State d={d} />}
      {c && !(done && whole && d.saved?.to === shown) && <Choose d={faceOf(d, c)} c={c} />}
    </Sheet>
  );
}

/** Every download, to see what each one takes and get rid of it. */
export function Downloads() {
  const t = useT();
  const docs = useStore(library, (s) => s.docs);
  const list = docs.filter((d) => d.saved && d.saved.have > 0).sort((a, b) => b.saved!.size - a.saved!.size);
  const [open, setOpen] = useState<string | null>(null);
  if (!list.length && !open) return null;
  return (
    <div>
      <div className="row"><b className="grow">{t('downloads')}</b><span className="hint">{bytes(list.reduce((n, d) => n + d.saved!.size, 0))}</span></div>
      <ul className="downs">
        {list.map((d) => (
          <li key={d.id}>
            <button onClick={() => setOpen(d.id)}><span>{d.title}</span><small>{bytes(d.saved!.size)}</small><Icon name="right" size={17} /></button>
          </li>
        ))}
      </ul>
      {open && <Download id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export const downloadLabel = (d: DocMeta, t = tr) => t(d.saved ? 'downloadSeen' : 'downloadAudio');
