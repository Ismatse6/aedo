import { bestDeviceVoice, deviceVoices } from './device';
import { baseLang } from './lang';
import { activeServer, settings } from './settings';
import { engineAction, getInfo, getVoices, liveUrl, locate, nextChange, openaiVoices, ServerError, whyLost, type ServerProblem } from './server';
import { Store } from './store';
import type { DocMeta, ServerConfig, ServerInfo, Voice, VoiceRef } from './types';

/** Live state of the active server, shared by the whole interface. */
export interface ServerStatus {
  id: string | null;
  state: 'none' | 'checking' | 'online' | 'offline';
  problem?: ServerProblem;
  info?: ServerInfo;
  voices: Voice[];
  /** Those a character of a novel can have, which are not offered as narrators. */
  cast?: Voice[];
}

export const status = new Store<ServerStatus>({ id: null, state: 'none', voices: [] });

export type Known = Pick<Voice, 'engine' | 'id' | 'lang' | 'gender'>;
const KEY = 'aedo.narrators';
let known: Known[] | undefined;
/** The narrators of the server, also while it is off: what was saved has to go on sounding the same. */
export function narrators(): Known[] {
  if (!known)
    try {
      known = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Known[];
    } catch {
      known = [];
    }
  return known;
}
status.subscribe(() => {
  const { state, voices } = status.get();
  if (state !== 'online' || !voices.length) return;
  const next = voices.map(({ engine, id, lang, gender }) => ({ engine, id, lang, gender }));
  if (JSON.stringify(next) === JSON.stringify(narrators())) return;
  known = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private window */
  }
});

let ticket = 0;

export async function refreshServer(): Promise<void> {
  const s = activeServer(settings.get());
  const mine = ++ticket;
  if (!s) return status.set({ id: null, state: 'none', voices: [], cast: undefined, info: undefined, problem: undefined });
  if (status.get().id !== s.id) status.set({ id: s.id, state: 'checking', voices: [], cast: undefined, info: undefined, problem: undefined });
  try {
    // Not sure where it is: ask every address at once instead of waiting for a dead one to give up.
    const spare = settings.get().servers.filter((x) => x.kind === 'aedo' && x.id !== s.id);
    if (s.kind === 'aedo' && (s.others?.length || spare.length) && status.get().state !== 'online' && !(await locate(s))) {
      // A computer with two systems has a server in each, and only one is on at a time.
      const up = (await Promise.all(spare.map(async (x) => ((await locate(x)) ? x : null)))).find(Boolean);
      if (mine !== ticket) return;
      if (up) {
        settings.set({ activeServer: up.id });
        return refreshServer();
      }
      throw new ServerError(whyLost(s));
    }
    const [info, { voices, cast }] = s.kind === 'aedo' ? await Promise.all([getInfo(s), getVoices(s)]) : [undefined, { voices: await openaiVoices(s), cast: undefined }];
    if (mine !== ticket) return;
    // First what it can do: whoever hears that it is back asks for it.
    if (info) remember(s, info);
    status.set({ state: 'online', info, voices, cast, problem: undefined });
  } catch (e) {
    if (mine === ticket) status.set({ state: 'offline', problem: e instanceof ServerError ? e.problem : 'unreachable' });
  }
}

/**
 * Keeps a question open to the server in use, which it answers when something changes there: a new book, a note,
 * someone in the family. Only while the app is in sight, to leave the battery alone.
 */
export function listen(): () => void {
  let waiting = '';
  let line = new AbortController();
  const hush = () => {
    waiting = '';
    line.abort();
  };
  const look = () => {
    const s = activeServer(settings.get());
    const { id, state, info } = status.get();
    const seen = state === 'online' && s?.id === id && document.visibilityState === 'visible' ? info?.changes : undefined;
    if (!s || !seen) return hush();
    if (waiting === `${id} ${seen}`) return;
    hush();
    waiting = `${id} ${seen}`;
    const { signal } = (line = new AbortController());
    void (async () => {
      try {
        while (!signal.aborted && (await nextChange(s, seen, signal)) === seen);
      } catch {
        // Perhaps it has been turned off. The pause is for a server that is there and answers badly.
        await new Promise((r) => setTimeout(r, 5000));
      }
      if (signal.aborted) return;
      waiting = '';
      void refreshServer();
    })();
  };
  look();
  const off = status.subscribe(look);
  document.addEventListener('visibilitychange', look);
  return () => {
    off();
    document.removeEventListener('visibilitychange', look);
    hush();
  };
}

/** What belongs to everyone, like the engines, is for its administrator. Servers from before let anyone. */
export const runs = (i?: ServerInfo) => !!i && i.owner !== false;

/** Whether there is anything to see of its graphics card. Without one, the jobs that were paused can still be resumed there. */
export const hasCard = (i: ServerInfo) => !!i.card && (i.device.kind !== 'cpu' || !!i.paused);

/** The engine leaves the graphics card when nobody listens. Opening a document gives it time to come back. */
export async function wake(voice: () => VoiceRef | null) {
  await refreshServer();
  const v = voice();
  const s = v && serverOf(v);
  if (!s || s.kind !== 'aedo' || s.id !== status.get().id) return;
  const { info } = status.get();
  // One that is not that of the server is only for whoever listens to it. And nobody listens yet: it takes the place of no job.
  if (info?.engines.find((e) => e.id === v.engine)?.state === 'installed') await engineAction(s, v.engine, 'load', v.engine === info.default_engine, true).catch(() => {});
}

/** Keeps the addresses the server gives today, so that tomorrow it is found from anywhere. */
function remember(s: ServerConfig, info: ServerInfo) {
  // The server does not know right now who anyone is: nobody has become someone else.
  if (info.family?.lost) return;
  const others = [...new Set([liveUrl(s), ...(info.addresses ?? [])])].filter((u) => u !== s.url).slice(0, 6);
  const library = !!info.library;
  const notes = !!info.library?.notes;
  const mayHide = !!info.library?.private;
  const noUpload = info.library?.upload?.may === false;
  const apart = !!info.family?.apart;
  const use = info.use;
  const me = info.family?.me ?? undefined;
  // What is shown was allowed in the name of someone: for another person, or in no family, it is asked for again.
  const same = use === s.use && me?.id === s.me?.id;
  if (same && me?.name === s.me?.name && me?.color === s.me?.color && me?.sure === s.me?.sure && mayHide === !!s.private && noUpload === !!s.noUpload && apart === !!s.apart && info.name === s.name && library === !!s.library && notes === !!s.notes && String(others) === String(s.others ?? [])) return;
  settings.set((x) => ({ servers: x.servers.map((y) => (y.id === s.id ? { ...y, name: info.name, others, library, notes, private: mayHide, noUpload, apart, use, me, ...(!same && { show: undefined, noteOpen: undefined }) } : y)) }));
}

export const speaks = (v: Voice, lang: string) => !v.lang || v.lang === 'multi' || baseLang(v.lang) === baseLang(lang);

export const toRef = (v: Voice, source: string): VoiceRef => ({ source, engine: v.engine, id: v.id, name: v.name, lang: v.lang });

/** Chosen some time ago, a voice may have another name today. */
function named(r: VoiceRef): VoiceRef {
  const name = r.source === status.get().id && status.get().voices.find((v) => v.id === r.id && v.engine === r.engine)?.name;
  return name && name !== r.name ? { ...r, name } : r;
}

/** Best voice for a language: the one chosen before, then the server's. Without a server, the device's. */
export function resolveVoice(lang: string, own?: VoiceRef): VoiceRef | null {
  const s = settings.get();
  const srv = activeServer(s);
  const st = status.get();
  const usable = (r?: VoiceRef) => {
    if (!r) return false;
    if (r.source === 'device') return !deviceVoices.get().asked || deviceVoices.get().list.some((v) => v.id === r.id);
    if (r.source !== srv?.id) return false;
    return st.state !== 'online' || st.voices.some((v) => v.id === r.id && v.engine === r.engine);
  };
  // The same narrator in another of the user's servers is still the chosen voice.
  const here = (r?: VoiceRef) =>
    r && srv && r.source !== srv.id && r.source !== 'device' && st.voices.some((v) => v.id === r.id && v.engine === r.engine) ? { ...r, source: srv.id } : r;
  const mine = here(own);
  if (usable(mine)) return named(mine!);
  const saved = here(s.voices[baseLang(lang)]);
  if (usable(saved)) return named(saved!);
  if (srv && st.voices.length) {
    const engine = st.info?.default_engine ?? st.info?.engines.find((e) => e.state === 'ready')?.id;
    const fit = st.voices.filter((v) => speaks(v, lang));
    const best = fit.find((v) => v.engine === engine && v.native) ?? fit.find((v) => v.engine === engine) ?? fit.find((v) => v.native) ?? fit[0] ?? st.voices[0];
    return toRef(best, srv.id);
  }
  // Its audio may be saved here even though the server is out of reach.
  if (srv) return usable(s.lastVoices[baseLang(lang)]) ? s.lastVoices[baseLang(lang)] : null;
  return fromDevice(lang);
}

export const sameVoice = (a?: VoiceRef | null, b?: VoiceRef | null) => !!a && !!b && a.engine === b.engine && a.id === b.id;

/** The voice that reads a document. One whose audio was downloaded is still good when its server is gone. */
export function voiceOf(d: DocMeta): VoiceRef | null {
  const v = resolveVoice(d.lang, d.voice);
  return d.saved && sameVoice(d.voice, d.saved.voice) && !sameVoice(v, d.voice) ? d.saved.voice : v;
}

function fromDevice(lang: string): VoiceRef | null {
  const v = bestDeviceVoice(lang);
  return v ? toRef(v, 'device') : null;
}

/** The voice of this device that takes over when the server does not answer. */
export function standInVoice(lang: string): VoiceRef | null {
  const s = settings.get();
  if (!s.standIn) return null;
  const chosen = s.standInVoices[baseLang(lang)] ?? s.voices[baseLang(lang)];
  return chosen?.source === 'device' && deviceVoices.get().list.some((v) => v.id === chosen.id) ? chosen : fromDevice(lang);
}

export const serverOf = (r: VoiceRef): ServerConfig | null => settings.get().servers.find((s) => s.id === r.source) ?? null;
