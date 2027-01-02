import { uiLang } from './i18n';
import { setClock, sign, tune } from './sign';
import type { Chapter, Character, Claim, EngineInfo, How, LibraryView, LinkedDevice, Mark, Note, Person, Profile, Relative, ServerConfig, ServerInfo, SharedBook, ShownBook, Stop, TheirNote, Uploads, Use, Voice } from './types';

export type ServerProblem = 'unreachable' | 'mixed' | 'auth' | 'code' | 'not-aedo' | 'old' | 'busy' | 'failed' | 'bad-link';

export class ServerError extends Error {
  constructor(
    public problem: ServerProblem,
    public detail = '',
    public status = 0,
  ) {
    super(detail || problem);
    this.name = 'ServerError';
  }
}

const isPrivate = (h: string) =>
  /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[?(?:::1|f[cd]|fe80))/i.test(h) || /\.(?:local|lan|home|internal)$/i.test(h);

/** An HTTPS page cannot call plain HTTP, except for the local network in recent Chromium browsers. */
export function mixedBlocked(url: string): boolean {
  if (typeof location === 'undefined' || location.protocol !== 'https:' || !url.startsWith('http:')) return false;
  const host = new URL(url).hostname;
  if (host === 'localhost' || host.startsWith('127.')) return false;
  const chrome = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0);
  return !(chrome >= 142 && isPrivate(host));
}

export function normalizeUrl(raw: string): string {
  let s = raw.trim();
  if (!s) throw new ServerError('bad-link');
  if (!/^https?:\/\//i.test(s)) {
    const host = s.split(/[/:]/)[0];
    s = (isPrivate(host) || !host.includes('.') ? 'http://' : 'https://') + s;
  }
  try {
    const u = new URL(s);
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    throw new ServerError('bad-link');
  }
}

/** Reads what the server's QR contains: `<address>/#/pair?code=ABCD-EFGH`. */
export function parsePairLink(raw: string): { url: string; code: string } | null {
  const m = /^(.*?)\/?#\/pair\?(.*)$/.exec(raw.trim());
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  const code = q.get('code');
  if (!code) return null;
  try {
    return { url: normalizeUrl(q.get('server') ?? m[1]), code: code.toUpperCase() };
  } catch {
    return null;
  }
}

interface CallOptions {
  /** A file, instead of the JSON of `body`. */
  raw?: Blob;
  body?: unknown;
  method?: string;
  signal?: AbortSignal;
  /** What is asked for is long: the signal also stops it once it has begun to arrive. */
  long?: boolean;
  timeout?: number;
}

type Target = Pick<ServerConfig, 'url' | 'token'> & Partial<Pick<ServerConfig, 'id' | 'kind' | 'others'>>;

/** The address that answers right now, which changes when leaving home and coming back. */
const live = new Map<string, string>();
const looking = new Map<string, Promise<string | null>>();

/** Why none of the addresses of a server was good, when something did answer. */
const reasons = new Map<string, ServerProblem>();
export const whyLost = (s: Target): ServerProblem => (s.id && reasons.get(s.id)) || 'unreachable';

export const liveUrl = (s: Target) => (s.id && live.get(s.id)) || s.url;

/** Asks every known address at once and keeps the first one where this same server answers. */
export function locate(s: Target): Promise<string | null> {
  const id = s.id;
  const urls = [...new Set([liveUrl(s), s.url, ...(s.others ?? [])])].filter((u) => !mixedBlocked(u));
  if (!id || !urls.length) return Promise.resolve(null);
  const now = looking.get(id);
  if (now) return now;
  reasons.delete(id);
  const job = Promise.any(
    urls.map(async (url) => {
      // Another network can have a different computer at the same address: only mine can sign the answer.
      const r = await send({ url, token: s.token, kind: 'aedo', loose: true }, '/api/health', { timeout: 5000 });
      if (r.mine) return url;
      const h = (await r.json().catch(() => null)) as Health | null;
      if (h?.app === 'aedo' && h.id === id) reasons.set(id, h.signs ? 'auth' : 'old');
      throw new ServerError('not-aedo');
    }),
  )
    .then((url) => {
      live.set(id, url);
      return url;
    })
    .catch(() => null)
    .finally(() => looking.delete(id));
  looking.set(id, job);
  return job;
}

async function call(s: Target, path: string, o: CallOptions = {}): Promise<Response> {
  const url = liveUrl(s);
  try {
    return await send({ url, token: s.token, kind: s.kind }, path, o);
  } catch (e) {
    const lost = e instanceof ServerError && (e.problem === 'unreachable' || e.problem === 'mixed' || (e.problem === 'not-aedo' && !!s.id));
    if (!lost || !s.others?.length) throw e;
    const found = await locate(s);
    if (o.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (!found || found === url) throw e;
    return send({ url: found, token: s.token, kind: s.kind }, path, o);
  }
}

/** `mine`: the answer is signed by the server that has the key of this device. With `loose`, one that is not is also given. */
type Answer = Response & { mine?: boolean };

async function send(s: { url: string; token?: string; kind?: ServerConfig['kind']; loose?: boolean }, path: string, o: CallOptions, again = true): Promise<Answer> {
  if (mixedBlocked(s.url)) throw new ServerError('mixed');
  const timer = new AbortController();
  const id = setTimeout(() => timer.abort(), o.timeout ?? 12000);
  const stop = () => timer.abort();
  o.signal?.addEventListener('abort', stop);
  const headers: Record<string, string> = { 'Accept-Language': uiLang() };
  const method = o.method ?? (o.body !== undefined ? 'POST' : 'GET');
  // Servers of others only know the key itself. One of Aedo never gets it again after linking.
  const signed = s.token && s.kind !== 'openai' ? sign(s.token, method, path) : null;
  if (signed) headers.Authorization = signed.header;
  else if (s.token) headers.Authorization = `Bearer ${s.token}`;
  if (o.raw) headers['Content-Type'] = o.raw.type;
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';
  const init: RequestInit & { targetAddressSpace?: string } = {
    method,
    headers,
    body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
    signal: timer.signal,
  };
  try {
    const r: Answer = await fetch(s.url + path, init);
    r.mine = !!signed && r.headers.get('X-Aedo-Proof') === signed.proof;
    if (r.ok && signed && !r.mine && !s.loose) throw new ServerError('not-aedo');
    if (r.ok) return r;
    let detail = '';
    let j: { detail?: unknown; error?: { message?: string }; signs?: boolean; clock?: number } = {};
    try {
      j = (await r.json()) as typeof j;
      detail = typeof j.detail === 'string' ? j.detail : (j.error?.message ?? '');
    } catch {
      /* not JSON */
    }
    if (r.status === 401 && signed) {
      if (r.mine && j.clock && again) {
        // One of the two clocks is wrong. It does not matter which.
        setClock(s.token!, j.clock);
        return await send(s, path, o, false);
      }
      if (!j.signs) throw new ServerError('old', detail);
    }
    // Another computer at the same address knows nothing of it either: that is not a reason to send it everything again.
    if (r.status === 404 && signed && !r.mine && !s.loose) throw new ServerError('not-aedo', detail);
    if (r.status === 401 || r.status === 403) throw new ServerError('auth', detail);
    if (r.status === 429 || r.status === 503) throw new ServerError('busy', detail);
    throw new ServerError('failed', detail || `HTTP ${r.status}`, r.status);
  } catch (e) {
    if (e instanceof ServerError) throw e;
    if (o.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    throw new ServerError('unreachable', (e as Error).message);
  } finally {
    clearTimeout(id);
    if (!o.long) o.signal?.removeEventListener('abort', stop);
  }
}

export interface Health {
  app: string;
  id?: string;
  name: string;
  /** Not for a stranger who calls from the internet. */
  version?: string;
  /** Knows who calls by their signature. Older servers do not. */
  signs?: boolean;
  /** The page is open on the very computer that runs the server. */
  local?: boolean;
}

export async function health(url: string, timeout = 6000): Promise<Health> {
  const r = await call({ url }, '/api/health', { timeout });
  const j = (await r.json().catch(() => null)) as Health | null;
  if (j?.app !== 'aedo') throw new ServerError('not-aedo');
  return j;
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || 'Aedo';
}

const newId = () => Math.random().toString(36).slice(2, 10);

export async function pair(url: string, code: string | null): Promise<ServerConfig> {
  const h = await health(url);
  try {
    const r = await call({ url }, code ? '/api/pair' : '/api/pair/local', { body: { code: code ?? undefined, device: deviceName() } });
    const j = (await r.json()) as { token: string; server_id: string; name?: string };
    return { id: j.server_id || newId(), name: j.name || h.name, kind: 'aedo', url, token: j.token, addedAt: Date.now() };
  } catch (e) {
    if (e instanceof ServerError && (e.problem === 'auth' || e.problem === 'busy')) throw new ServerError('code', e.detail);
    throw e;
  }
}

export async function getInfo(s: ServerConfig, signal?: AbortSignal): Promise<ServerInfo> {
  const from = Date.now();
  const r = await call(s, '/api/info', { signal });
  const to = Date.now();
  const info = (await r.json()) as ServerInfo & { now?: number };
  if (info.now && s.token) tune(s.token, info.now, from, to);
  return info;
}
/** Answers as soon as something is no longer as `seen`, or after a while if nothing changes. */
export const nextChange = async (s: ServerConfig, seen: string, signal: AbortSignal) => ((await (await call(s, `/api/changes?seen=${encodeURIComponent(seen)}`, { signal, timeout: 40000 })).json()) as { changes: string }).changes;
/** The narrators, and apart the voices for characters, which older servers do not have. */
export const getVoices = async (s: ServerConfig) => (await (await call(s, '/api/voices')).json()) as { voices: Voice[]; cast?: Voice[] };
export const engineAction = async (s: ServerConfig, id: string, action: 'install' | 'load' | 'unload' | 'remove' | 'cancel', /** Whether it becomes the engine of the server, for everyone. */ keep = true, /** Just in case: only if it takes the graphics card from nobody. */ spare = false) =>
  (await (await call(s, `/api/engines/${id}/${action}`, { method: 'POST', ...((!keep || spare) && { body: { keep, spare } }) })).json()) as EngineInfo;

export const getDevices = async (s: ServerConfig) => ((await (await call(s, '/api/devices')).json()) as { devices: LinkedDevice[] }).devices;
export const removeDevice = (s: ServerConfig, id: string) => call(s, `/api/devices/${id}`, { method: 'DELETE' });
/** Its administrator has seen that it is linked. */
export const knowDevice = (s: ServerConfig, id: string) => call(s, `/api/devices/${id}`, { body: { known: true } });
export const setOwner = (s: ServerConfig, id: string, owner: boolean) => call(s, `/api/devices/${id}`, { body: { owner } });
export const newPairing = async (s: ServerConfig) => (await (await call(s, '/api/pair/new', { method: 'POST' })).json()) as { code: string; link: string; svg: string; expires: number };

export async function extract(s: ServerConfig, url: string, timeout = 30000): Promise<{ url: string; html: string }> {
  return (await (await call(s, '/api/extract', { body: { url }, timeout })).json()) as { url: string; html: string };
}

// The books it keeps for everyone

const LONG = 600000;
const bookUrl = (id: string, part = '') => `/api/library/${encodeURIComponent(id)}${part && `/${part}`}`;
export const getBooks = async (s: ServerConfig) => (await (await call(s, '/api/library', { timeout: 30000 })).json()) as { books: SharedBook[]; rev: number };
export const putBook = async (s: ServerConfig, o: { card: object; chapters: Chapter[]; parts: string[]; private?: boolean }) =>
  (await (await call(s, '/api/library', { body: o, timeout: LONG })).json()) as { id: string; missing: string[]; left?: number | null };
/** Its footnotes, when it was uploaded without them. Only whoever uploaded it can, and a server from before does not know how. */
export const putFeet = (s: ServerConfig, id: string, chapters: Chapter[]) => call(s, bookUrl(id, 'feet'), { body: { chapters }, timeout: LONG });
export const putBookPart = (s: ServerConfig, id: string, part: string, raw: Blob) => call(s, bookUrl(id, part), { method: 'POST', raw, timeout: LONG });
export const getBookText = async (s: ServerConfig, id: string) => ((await (await call(s, bookUrl(id, 'text'), { timeout: 60000 })).json()) as { chapters: Chapter[] }).chapters;
export const getBookPart = async (s: ServerConfig, id: string, part: 'cover' | 'original', signal?: AbortSignal) => (await call(s, bookUrl(id, part), { signal, long: !!signal, timeout: 60000 })).blob();
/** For everyone, or only for me. It gets another name. */
export const turnBook = async (s: ServerConfig, id: string, mine: boolean) => ((await (await call(s, bookUrl(id), { body: { private: mine } })).json()) as { id: string }).id;
/** To its administrator, those that only their owner sees: not what they are, but what they take. */
export const getPrivate = async (s: ServerConfig) => ((await (await call(s, '/api/private')).json()) as { books: PrivateBook[] }).books;
export interface PrivateBook { id: string; size: number; added: number; by: string }
export const setView = (s: ServerConfig, view: LibraryView) => call(s, '/api/view', { body: view });
export const dropBook = (s: ServerConfig, id: string) => call(s, bookUrl(id), { method: 'DELETE' });

/** The notes of the others who have this book. Mine only come back if they are from another device. */
export const getNotes = async (s: ServerConfig, id: string) => ((await (await call(s, bookUrl(id, 'notes'))).json()) as { notes: TheirNote[] }).notes;
export const sendNotes = async (s: ServerConfig, id: string, body: { name: string; notes: object[] }) => ((await (await call(s, bookUrl(id, 'notes'), { body })).json()) as { notes: TheirNote[] }).notes;

// Between the devices of a person

/** What is carried of a book. `by`: the device where it was. */
export interface Carried {
  stop?: Stop & { progress: number; page?: number; done?: number; by?: string };
  marks?: Mark[];
  notes?: Omit<Note, 'doc'>[];
  gone?: Record<string, number>;
  /** The versions of each of those notes that were known to whoever deleted it, from the last one that the others also had. */
  wiped?: Record<string, number[]>;
  /** Notes that were closed, when they do not fit whole. */
  shut?: Record<string, number>;
}
export interface SyncInfo {
  state: 'off' | 'waiting' | 'on';
  devices: { device: string; name: string; me: boolean }[];
  /** Devices that already carry what they read, among which the person can say which ones are theirs. */
  groups: { id: string; devices: { device: string; name: string }[] }[];
}
export const getSync = async (s: ServerConfig) => (await (await call(s, '/api/sync')).json()) as SyncInfo;
export const setSync = async (s: ServerConfig, o: { on: boolean; join?: string } | { device: string; yes: boolean }) => (await (await call(s, '/api/sync', { body: o })).json()) as SyncInfo;
export const swapBooks = async (s: ServerConfig, o: { group: string; since: number; want: string[]; books: Record<string, Carried> }) =>
  (await (await call(s, '/api/sync/books', { body: o, timeout: 60000 })).json()) as {
    group: string; rev: number; more: boolean; books: Record<string, Carried>;
    /** Asked for, and still to come. */ left?: string[]; /** They do not fit, and there they are as they were. */ over?: string[];
  };

// The family

export const setUse = (s: ServerConfig, use: Use) => call(s, '/api/use', { body: { use } });
export const getUploads = async (s: ServerConfig) => (await (await call(s, '/api/uploads')).json()) as Uploads;
export const setUploads = async (s: ServerConfig, o: { who?: Uploads['who']; day?: number | null; id?: string; may?: boolean }) => (await (await call(s, '/api/uploads', { body: o })).json()) as Uploads;
export const setLimit = (s: ServerConfig, gb: number) => call(s, '/api/limit', { body: { gb } });
export const getFamily = async (s: ServerConfig) => (await (await call(s, '/api/family')).json()) as { people: Relative[]; me: string | null; asks?: Claim[]; rev: number };
export const addPerson = async (s: ServerConfig, p: { name: string; color?: number; me?: boolean }) => (await (await call(s, '/api/family', { body: p })).json()) as Relative;
export const changePerson = (s: ServerConfig, p: Person) => call(s, `/api/family/${p.id}`, { body: { name: p.name, color: p.color } });
export const setAdmin = (s: ServerConfig, id: string, admin: boolean) => call(s, `/api/family/${id}`, { body: { admin } });
export const dropPerson = (s: ServerConfig, id: string) => call(s, `/api/family/${id}`, { method: 'DELETE' });
export const choosePerson = (s: ServerConfig, id: string | null) => call(s, '/api/family/me', { body: { id } });
export const confirmDevice = (s: ServerConfig, device: string, yes: boolean) => call(s, '/api/family/sure', { body: { device, yes } });
export const getProfile = async (s: ServerConfig, id: string) => (await (await call(s, `/api/family/${id}`)).json()) as Profile;
export const sendShown = (s: ServerConfig, o: { reading?: ShownBook[]; books?: ShownBook[] }) => call(s, '/api/family/show', { body: o });

export interface ScannedPage {
  width: number;
  height: number;
  lines: { text: string; x: number; y: number; w: number; h: number }[];
}

export const readPage = async (s: ServerConfig, image: Blob, signal?: AbortSignal) =>
  (await (await call(s, '/api/ocr', { method: 'POST', raw: image, signal, timeout: 150000 })).json()) as ScannedPage;

export interface SpeechRequest {
  text: string;
  voice: string;
  engine: string;
  lang: string;
  /** Seconds of silence after the text. */
  pause?: number;
  /** Lower goes first: 0 is what is about to be heard. */
  priority?: number;
}

export async function speech(s: ServerConfig, r: SpeechRequest, signal?: AbortSignal): Promise<Blob> {
  const res =
    s.kind === 'aedo'
      ? await call(s, '/api/speech', { body: { ...r, format: 'mp3' }, signal, timeout: 240000 })
      : await call(s, '/audio/speech', {
          body: { model: s.model || r.engine || 'tts-1', input: r.text, voice: r.voice, response_format: 'mp3' },
          signal,
          timeout: 240000,
        });
  const type = res.headers.get('Content-Type')?.split(';')[0] ?? '';
  const buf = await res.arrayBuffer();
  if (!buf.byteLength || /json|html|text\//.test(type)) throw new ServerError('failed', 'empty audio');
  return new Blob([buf], { type: type.startsWith('audio/') ? type : 'audio/mpeg' });
}

/** A sentence of an order: its key here, what to say and the silence after it. */
/** Its key, its text, the silence after it and, if a character says it, their voice. */
export type OrderLine = [string, string, number, string?];

/** Leaves the server making the audio of a whole book, which goes on even if this device goes away. */
export const orderBatch = (s: ServerConfig, name: string, o: { tag: string; engine: string; voice: string; lang: string; lines: OrderLine[] }, signal?: AbortSignal) =>
  call(s, `/api/batch/${encodeURIComponent(name)}`, { body: o, signal, timeout: 120000 });
export const dropBatch = (s: ServerConfig, name: string) => call(s, `/api/batch/${encodeURIComponent(name)}`, { method: 'DELETE' });

export interface Delivery {
  tag: string;
  total: number;
  /** How many the server has made. */
  ready: number;
  /** Where to go on. Asking from there also tells the server that the rest arrived. */
  next: number;
  error: string | null;
  /** Its administrator has stopped the jobs. */
  paused?: boolean;
  /** Seconds until it ends, by what this voice usually takes. */
  left?: number;
  /** Without data, the voice could not say it. */
  clips: { key: string; data: ArrayBuffer | null; seconds: number }[];
}

/** What is made of an order from a sentence on. With nothing new yet, the server takes its time to answer. Null when it does not know of it. */
export async function collectBatch(s: ServerConfig, name: string, from: number, signal?: AbortSignal): Promise<Delivery | null> {
  let buf: ArrayBuffer;
  try {
    buf = await (await call(s, `/api/batch/${encodeURIComponent(name)}/${from}`, { signal, timeout: 120000 })).arrayBuffer();
  } catch (e) {
    if (e instanceof ServerError && e.status === 404) return null;
    // Cut halfway through the delivery.
    if (!(e instanceof ServerError) && (e as Error).name !== 'AbortError') throw new ServerError('unreachable', (e as Error).message);
    throw e;
  }
  const n = new DataView(buf).getUint32(0);
  const { items, ...head } = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as Omit<Delivery, 'clips'> & { items: [string, number, number][] };
  let at = 4 + n;
  return { ...head, clips: items.map(([key, size, seconds]) => ({ key, seconds, data: size ? buf.slice(at, (at += size)) : null })) };
}

// The graphics card

/** One way of doing a job: with what model, the memory it takes and how much it does in a second. */
export interface Way { how: How | null; name: string; mb: number; pace: number; /** It has been measured in that computer. */ sure: boolean }
export interface Plan {
  fits: boolean;
  loaded: boolean;
  /** What takes the room it needs: the voice, or other programs. */
  why: 'voice' | 'others' | null;
  total_mb: number;
  used_mb: number;
  ways: Way[];
  /** Seconds of work that go before it. */
  ahead: number;
  paused: boolean;
}
export interface CardJob { kind: 'cast' | 'translate' | 'audio'; state: TextDelivery['state']; p: number | null; left: number | null; /** Only of one's own. */ title: string | null; mine: boolean }
export interface Card {
  name: string;
  kind: string;
  total_mb: number;
  used_mb: number;
  others_mb: number;
  /** It tells what other programs take. */
  known: boolean;
  parts: { id: string; name: string; kind: 'voice' | 'text'; mb: number; /** It is not measured: what it usually takes. */ about: boolean; busy: boolean }[];
  jobs: CardJob[];
  /** Devices that are listening. */
  listening: number;
  paused: boolean;
}
export const getCard = async (s: ServerConfig) => (await (await call(s, '/api/card')).json()) as Card;
export const pauseJobs = async (s: ServerConfig, paused: boolean) => (await (await call(s, '/api/card', { body: { paused } })).json()) as Card;
/** `query`: the kind of job, with its language or its engine. */
export const getPlan = async (s: ServerConfig, query: string) => (await (await call(s, `/api/plan/${query}`)).json()) as Plan;

// What is done with the text of a book

/** Chapter, block and text. The title of a chapter is its block -1. */
export type TextBlock = [number, number, string];
const textUrl = (name: string, part?: string | number) => `/api/text/${encodeURIComponent(name)}${part === undefined ? '' : `/${part}`}`;
export const orderText = (s: ServerConfig, name: string, o: { tag: string; lang: string; title: string; author: string; at: [number, number]; whole: boolean; rev: number; how?: How; blocks: TextBlock[] }, signal?: AbortSignal) =>
  call(s, textUrl(name), { body: o, signal, timeout: 120000 });
/** Who says each thing in a novel. It arrives with the pieces of each paragraph, those of someone with their turn. */
export interface CastOrder {
  tag: string;
  title: string;
  author: string;
  at: [number, number];
  rev: number;
  how?: How;
  blocks: [number, number, [number | null, string][]][];
  /** What is already known, to go on from there. */
  people?: Character[];
  narrator?: number | null;
  who?: [number, number, number[]][];
}
export type CastItem = ['people', Character[], number | null] | ['who', number, number, [number, number][]];
export const orderCast = (s: ServerConfig, name: string, o: CastOrder, signal?: AbortSignal) => call(s, textUrl(name), { body: { ...o, kind: 'cast' }, signal, timeout: 120000 });
export const moveText = (s: ServerConfig, name: string, o: { at: [number, number]; whole: boolean; rev: number; how?: How }, signal?: AbortSignal) => call(s, textUrl(name, 'at'), { body: o, signal });
export const dropText = (s: ServerConfig, name: string) => call(s, textUrl(name), { method: 'DELETE' });

export interface TextDelivery<T = TextBlock> {
  tag: string;
  total: number;
  done: number;
  next: number;
  /** There will be no more. */
  over: boolean;
  /** It is at it, the voice is using the graphics card, there is no room in it, another one goes first, it was stopped, or there is no need for more yet. */
  state: 'working' | 'voice' | 'room' | 'queued' | 'paused' | 'resting';
  /** Seconds until it ends, when there is a way to know. */
  left?: number | null;
  /** Changes with what is shown of it. */
  mark: string;
  error: string | null;
  items: T[];
}

const STATES: TextDelivery['state'][] = ['working', 'voice', 'room', 'queued', 'paused', 'resting'];

/** What is new since a point. With nothing yet, and while it is still at `mark`, the server takes its time to answer. Null when it does not know of it. */
export async function collectText<T = TextBlock>(s: ServerConfig, name: string, from: number, mark: string, signal?: AbortSignal): Promise<TextDelivery<T> | null> {
  try {
    const r = (await (await call(s, `${textUrl(name, from)}?mark=${mark}`, { signal, timeout: 60000 })).json()) as TextDelivery<T> & { waits?: boolean };
    // The first servers that could do this only told whether it was waiting for the voice, and a later one may know more states.
    const state = STATES.includes(r.state) ? r.state : r.waits ? 'voice' : 'working';
    return { ...r, state, mark: r.mark ?? '' };
  } catch (e) {
    if (e instanceof ServerError && e.status === 404) return null;
    throw e;
  }
}

/** Works with Kokoro-FastAPI, openedai-speech, LocalAI, Speaches and similar projects. */
export async function openaiVoices(s: ServerConfig): Promise<Voice[]> {
  for (const path of ['/audio/voices', '/voices']) {
    try {
      const j = (await (await call(s, path, { timeout: 6000 })).json()) as unknown;
      const list = Array.isArray(j) ? j : ((j as { voices?: unknown[]; data?: unknown[] }).voices ?? (j as { data?: unknown[] }).data);
      if (!Array.isArray(list) || !list.length) continue;
      return list.map((v): Voice => {
        const o = typeof v === 'string' ? { id: v } : (v as { id?: string; voice_id?: string; name?: string; language?: string });
        const id = String(o.id ?? (o as { voice_id?: string }).voice_id ?? (o as { name?: string }).name);
        return { engine: 'openai', id, name: String((o as { name?: string }).name ?? id), lang: (o as { language?: string }).language ?? kokoroLang(id) };
      });
    } catch (e) {
      if (e instanceof ServerError && (e.problem === 'auth' || e.problem === 'mixed' || e.problem === 'unreachable')) throw e;
    }
  }
  return ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'].map((id) => ({ engine: 'openai', id, name: id, lang: '' }));
}

/** Kokoro voices carry their language in the first letter: `ef_dora` is Spanish. */
function kokoroLang(id: string): string {
  const m = /^([abefhijpz])[fm]_/.exec(id);
  return m ? { a: 'en-US', b: 'en-GB', e: 'es', f: 'fr', h: 'hi', i: 'it', j: 'ja', p: 'pt-BR', z: 'zh' }[m[1]]! : '';
}

export async function testOpenai(s: ServerConfig) {
  await speech(s, { text: 'Hola.', voice: (await openaiVoices(s))[0].id, engine: s.model ?? '', lang: 'es' });
}
