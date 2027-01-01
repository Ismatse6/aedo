import { useEffect, useMemo, useState } from 'react';
import { analyse, blocksOf, castHow, castOn, casting, fixTurn, giveUp, giveVoice, goOn, partsOf } from '../lib/casting';
import { castKey, changed, countLines, MAN, mayCast, NARRATOR, WOMAN } from '../lib/cast';
import { getCast } from '../lib/db';
import { duration, useT, type Key } from '../lib/i18n';
import { toast } from '../lib/library';
import { player } from '../lib/player';
import { useForecast } from '../lib/plan';
import { playPreview, preview, stopPreview, voiceKey } from '../lib/preview';
import { ServerError } from '../lib/server';
import { runs, status, toRef } from '../lib/speech';
import { useStore } from '../lib/store';
import { shownIn } from '../lib/tongue';
import type { Cast, Character, DocMeta, How, Segment, Voice } from '../lib/types';
import { Estimate } from './Card';
import { Icon } from './icons';
import { Going, Sheet, Switch, type GoingProps } from './kit';
import { go } from './router';
import { VoicePicker } from './VoicePicker';

type T = ReturnType<typeof useT>;

/** What is known of who speaks in the open document, also when it is read with a single voice. */
export function useCast(d: DocMeta | null): Cast | null {
  const [cast, set] = useState<Cast | null>(null);
  const key = d && castKey(d.id, shownIn(d));
  useEffect(() => {
    set(null);
    if (!key) return;
    let gone = false;
    const off = changed.subscribe(() => changed.get().cast?.key === key && set(changed.get().cast));
    void getCast(key).then((c) => !gone && c && set((x) => x ?? c));
    return () => {
      gone = true;
      off();
    };
  }, [key]);
  return cast?.key === key ? cast : null;
}

/** Whether there is anything to offer: this server can find out who speaks, could learn to, or it is already known. */
export function useCasts(d: DocMeta | null): { can: boolean; cast: Cast | null } {
  const cast = useCast(d);
  const able = useStore(status, (s) => !!s.info?.cast || (!!s.info?.texts && runs(s.info)));
  // Left halfway another day.
  const online = useStore(status, (s) => s.state === 'online' && !!s.info?.cast);
  const key = d && castKey(d.id, shownIn(d));
  useEffect(() => {
    if (d && online) void goOn(d);
  }, [key, online]);
  return { can: !!d && mayCast(d.lang) && (able || !!cast?.people.length), cast };
}

export const nameOf = (cast: Cast, who: number, t: T): string =>
  who === MAN ? t('castMan') : who === WOMAN ? t('castWoman') : who === NARRATOR ? t('castNarrator') : (cast.people.find((p) => p.id === who)?.name ?? t('castNarrator'));

/** How its analysis is going, in a few words. */
export function useCasting(d: DocMeta): GoingProps | null {
  const t = useT();
  const s = useStore(casting, (x) => x[castKey(d.id, shownIn(d))]);
  if (!s) return null;
  const share = s.total ? s.done / s.total : undefined;
  if (s.state === 'failed') return { text: s.detail || (s.problem && s.problem !== 'failed' ? t(`p_${s.problem}`) : t('castFailed')), share, bad: true };
  const key = ({ translating: 'castTurns', meeting: 'castMeets', sharing: 'castShares', queued: 'castQueue', waiting: 'castVoice', room: 'jobsRoom', paused: 'jobsPaused', off: 'castWaits' } as const)[s.state];
  return { text: [t(key) + (share === undefined ? '…' : `: ${Math.floor(share * 100)} %`), s.left !== undefined && t('left', { t: duration(s.left, t) })].filter(Boolean).join(' · '), share, stuck: s.state === 'waiting' || s.state === 'room' };
}

/** The voices someone can have, with those that suit them first. */
function VoiceSelect({ list, value, who, label, pick }: { list: Voice[]; value: string; who?: Pick<Character, 'gender'>; label: string; pick: (id: string) => void }) {
  const t = useT();
  const groups = who?.gender === 'm' ? (['m', 'f'] as const) : (['f', 'm'] as const);
  return (
    <select className="field" aria-label={label} value={value} onChange={(e) => pick(e.target.value)}>
      {!list.some((v) => v.id === value) && <option value={value}>{t('castNoVoice')}</option>}
      {groups.map((g) => (
        <optgroup key={g} label={t(g === 'f' ? 'castWomen' : 'castMen')}>
          {list.filter((v) => v.gender === g).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

function Role({ d, cast, engine, list, name, about, who, person, lines }: { d: DocMeta; cast: Cast; engine: string; list: Voice[]; name: string; about?: string; who: number; person?: Character; lines?: number }) {
  const t = useT();
  const id = cast.voices[engine]?.[who]?.id ?? '';
  const v = list.find((x) => x.id === id);
  const source = useStore(status, (s) => s.id);
  const ref = v && source ? toRef(v, source) : null;
  const p = useStore(preview, (s) => (ref && s.key === voiceKey(ref) ? (s.loading ? 'loading' : 'on') : ''));
  return (
    <li className="role">
      <div>
        <b>{name}</b>
        {lines !== undefined && <small>{t(lines === 1 ? 'castLine' : 'castLines', { n: lines })}</small>}
        {about && <p className="hint">{about}</p>}
      </div>
      {list.length > 0 && (
        <span className="row">
          <button className={`ib ${p}`} disabled={!ref} aria-label={t('castHear', { n: name })} title={t('preview')} onClick={() => ref && playPreview(ref, 'es').catch((e: unknown) => toast(t(`p_${e instanceof ServerError ? e.problem : 'failed'}`), 'error'))}>
            {p === 'loading' ? <span className="spin" /> : <Icon name={p ? 'pause' : 'play'} size={19} />}
          </button>
          <VoiceSelect list={list} value={id} who={person ?? { gender: who === MAN ? 'm' : 'f' }} label={t('castVoiceOf', { n: name })} pick={(x) => void giveVoice(d, engine, who, x)} />
        </span>
      )}
    </li>
  );
}

/** The characters of a novel, each with their voice. `speaking`: who is speaking, and how to correct it. */
export function Characters({ d, onClose, speaking }: { d: DocMeta; onClose: () => void; speaking?: { name: string; fix: () => void } }) {
  const t = useT();
  const cast = useCast(d);
  const { info, state, cast: voices } = useStore(status, (s) => s);
  const main = useStore(player, (s) => s.voice);
  const now = useCasting(d);
  const [picking, setPicking] = useState(false);
  useEffect(() => stopPreview, []);
  const lines = useMemo(() => (cast ? countLines(cast) : new Map<number, number>()), [cast]);
  const engine = main && main.source !== 'device' ? main.engine : '';
  const list = (voices ?? []).filter((v) => v.engine === engine);
  const people = cast?.people ?? [];
  // Whoever speaks most, first. Until it is known, whoever appears most.
  const sorted = [...people].sort((a, b) => (lines.get(b.id) ?? 0) - (lines.get(a.id) ?? 0) || a.id - b.id);
  const busy = !!now && !now.bad;
  // Before starting, and when it is waiting for the graphics card: what it takes, and what to do if it does not fit.
  const [again, setAgain] = useState(false);
  const [picked, pick] = useState<How>();
  const [turned, pickTurn] = useState<How>();
  const ask = (!busy && (!people.length || !cast?.done || again)) || !!now?.stuck;
  const plan = useForecast(info?.cast && ask ? 'cast' : null, picked ?? cast?.how);
  const content = useStore(player, (s) => (s.doc?.id === d.id ? s.content : null));
  const parts = useMemo(() => (ask && content ? partsOf(blocksOf(content), again || cast?.renew ? null : cast) : 0), [ask, content, again, !cast]);
  const raw = useMemo(() => (ask && shownIn(d) && content ? content.chapters.reduce((n, x) => n + x.blocks.reduce((m, b) => m + (b.raw ? b.text.length : 0), 0), 0) : 0), [ask, content]);
  // While it waits for the translation, what has to fit is the model that does it.
  const turning = useStore(casting, (x) => !!x[castKey(d.id, shownIn(d))]?.turning);
  const turn = useForecast(raw ? `translate?lang=${encodeURIComponent(shownIn(d)!)}` : null, turned ?? d.tongue?.how);
  const first = turning && turn ? turn : plan;
  const choose = (how: How) => {
    (turning ? pickTurn : pick)(how);
    if (busy) void castHow(d, how);
  };
  const start = (anew?: boolean) => {
    setAgain(false);
    void analyse(d, anew, plan?.how).catch(() => {});
  };
  const teller = people.find((p) => p.id === cast?.narrator);
  return (
    <Sheet wide calm title={t('castTitle')} onClose={onClose}>
      {!people.length && <p className="hint">{t('castHint')}</p>}
      {now && <Going {...now} />}
      {speaking && (
        <div className="setrow">
          <div><b>{t('castNow', { n: speaking.name })}</b><p className="hint">{t('castFix')}</p></div>
          <button className="btn small" onClick={speaking.fix}>{t('castChange')}</button>
        </div>
      )}
      {people.length > 0 && cast && (
        <>
          <Switch label={t('castOn')} hint={t(teller ? 'castOnFirst' : 'castOnHint', { n: teller?.name ?? '' })} checked={cast.on || !!cast.later} onChange={(on) => void castOn(d, on)} />
          {cast.later && <p className="hint">{t('castLater')}</p>}
          {cast.on && main?.source === 'device' && <p className="hint">{t('castDevice')}</p>}
          <ul className="roles">
            {!teller && (
              <li className="role">
                <div><b>{t('castNarrator')}</b></div>
                <button className="btn" onClick={() => setPicking(true)}>{main?.name ?? t('chooseVoice')}</button>
              </li>
            )}
            {sorted.map((p) => <Role key={p.id} d={d} cast={cast} engine={engine} list={list} who={p.id} person={p} name={p.name} about={[p.id === cast.narrator && t('castTeller'), p.about].filter(Boolean).join(' ')} lines={lines.get(p.id) ?? 0} />)}
            {[MAN, WOMAN].map((w) => <Role key={w} d={d} cast={cast} engine={engine} list={list} who={w} name={t(w === MAN ? 'castMen2' : 'castWomen2')} lines={lines.get(w) ?? 0} />)}
          </ul>
          <p className="hint">{t('castDoubts')}</p>
        </>
      )}
      {state !== 'online' ? (
        !now && <p className="hint">{t('castOffline')}</p>
      ) : info?.cast ? (
        <>
        {first && ask && <Estimate f={first} units={busy ? 0 : parts} more={turn && raw ? turn.time(raw) : 0} choose={choose} />}
        <div className="row wrap end">
          {now?.bad && cast && !cast.done && !cast.paused && <button className="btn" onClick={() => void giveUp(d)}>{t('castStop')}</button>}
          {busy ? <button className="btn" onClick={() => void giveUp(d)}>{t('castStop')}</button>
            : cast && !cast.done && people.length ? <button className="btn main" onClick={() => start()}><Icon name="cast" size={19} />{t('castGoOn')}</button>
            : people.length ? <button className={again ? 'btn main' : 'btn'} onClick={() => (info.card && !again ? setAgain(true) : start(true))}>{again && <Icon name="cast" size={19} />}{t('castAgain')}</button>
            : <button className="btn main" onClick={() => start()}><Icon name="cast" size={19} />{t('castStart')}</button>}
        </div>
        </>
      ) : (
        <>
          <p>{t(!info?.texts ? 'castOld' : runs(info) ? 'castNeeds' : 'castNeedsOwner')}</p>
          {info?.texts && runs(info) && <button className="btn main" onClick={() => go('/settings/engines')}>{t('st_engines' as Key)}</button>}
        </>
      )}
      {picking && <VoicePicker lang={d.lang} onClose={() => setPicking(false)} />}
    </Sheet>
  );
}

/** Corrects who says something. */
export function WhoSpeaks({ d, chapter, seg, quote, onClose, all }: { d: DocMeta; chapter: number; seg: Segment; quote: string; onClose: () => void; all: () => void }) {
  const t = useT();
  const cast = useCast(d);
  if (!cast) return null;
  const lines = countLines(cast);
  // Those who speak around here are the likeliest.
  const near = new Map<number, number>();
  for (let b = seg.block - 25; b <= seg.block + 25; b++) for (const [who] of cast.who[chapter]?.[b] ?? []) near.set(who, (near.get(who) ?? 0) + 1);
  const people = [...cast.people].sort((a, b) => (near.get(b.id) ?? 0) - (near.get(a.id) ?? 0) || (lines.get(b.id) ?? 0) - (lines.get(a.id) ?? 0) || a.id - b.id);
  const pick = (who: number) => {
    void fixTurn(d, { chapter, block: seg.block, turn: seg.said!.turn! }, who);
    onClose();
  };
  return (
    <Sheet calm title={t('castWho')} onClose={onClose}>
      <q className="quoted">{quote}</q>
      <ul className="whos">
        {[...people.map((p) => p.id), MAN, WOMAN, NARRATOR].map((who) => (
          <li key={who}><button aria-pressed={seg.said?.who === who} onClick={() => pick(who)}><span>{nameOf(cast, who, t)}</span>{seg.said?.who === who && <Icon name="check" size={19} />}</button></li>
        ))}
      </ul>
      <button className="linkish" onClick={all}>{t('castAll')}</button>
    </Sheet>
  );
}
