import { getClip, hasClip, putClip, trimAudio, type AudioClip } from './db';
import { deviceSpeech } from './device';
import { settings } from './settings';
import { serverOf } from './speech';
import { ServerError, speech } from './server';
import type { VoiceRef } from './types';

/** Fast 53-bit string hash, plenty to tell sentences apart. */
export function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The server is left out: the same voice from another computer sounds the same, so its audio is still good. */
export const clipKey = (doc: string, v: VoiceRef, text: string, pause: number, /** Of a translation: the same words sound different in another language. */ to?: string) => `${doc}:${hash(`${v.engine}|${v.id}|${pause}|${text}${to ? `|${to}` : ''}`)}`;

export function measure(blob: Blob): Promise<number> {
  return new Promise((ok, fail) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio();
    const end = (f: () => void) => {
      a.onloadedmetadata = a.onerror = null;
      // Phones only allow a few players at a time, and this one is no longer needed.
      a.removeAttribute('src');
      a.load();
      URL.revokeObjectURL(url);
      f();
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      const d = a.duration;
      end(() => ok(Number.isFinite(d) ? d : 0));
    };
    a.onerror = () => end(() => fail(new ServerError('failed', 'unplayable audio')));
    a.src = url;
  });
}

const pending = new Map<string, Promise<AudioClip>>();
let sinceTrim = 0;

export interface ClipRequest {
  doc: string;
  voice: VoiceRef;
  text: string;
  pause: number;
  lang: string;
  to?: string;
  priority: number;
  keep?: boolean;
  signal?: AbortSignal;
}

/** What the phone's own voice says is not worth saving: it takes a moment to make it again. */
const fresh = new Map<string, AudioClip>();

async function deviceClip(key: string, r: ClipRequest): Promise<AudioClip> {
  const old = fresh.get(key);
  if (old) return old;
  const { data, seconds } = await deviceSpeech(r.text, r.voice.id, r.voice.lang, r.pause, r.priority === 0).catch((e: Error) => {
    // Dropped for another sentence that was more urgent: it is not that it cannot be said.
    if (e.message === 'tts stopped') throw new DOMException(e.message, 'AbortError');
    throw new ServerError('failed', e.message);
  });
  const c: AudioClip = { key, doc: r.doc, data, mime: 'audio/wav', duration: seconds, pause: r.pause, size: data.byteLength, usedAt: Date.now(), keep: 0 };
  fresh.set(key, c);
  if (fresh.size > 12) fresh.delete(fresh.keys().next().value!);
  return c;
}

/** Audio for one sentence: from this device if it was heard before, otherwise from the server. */
export async function clip(r: ClipRequest): Promise<AudioClip> {
  const key = clipKey(r.doc, r.voice, r.text, r.pause, r.to);
  const running = pending.get(key);
  if (running) return running;
  const job = (async () => {
    if (r.voice.source === 'device') return deviceClip(key, r);
    const saved = await getClip(key).catch(() => undefined);
    if (saved) {
      const keep = r.keep || saved.keep ? 1 : 0;
      if (keep !== saved.keep || Date.now() - saved.usedAt > 864e5) void putClip({ ...saved, keep, usedAt: Date.now() }).catch(() => {});
      return saved;
    }
    const server = serverOf(r.voice);
    if (!server) throw new ServerError('unreachable');
    const blob = await speech(server, { text: r.text, pause: r.pause, voice: r.voice.id, engine: r.voice.engine, lang: r.lang, priority: r.priority }, r.signal);
    const c: AudioClip = {
      key,
      doc: r.doc,
      data: await blob.arrayBuffer(),
      mime: blob.type,
      duration: await measure(blob),
      pause: server.kind === 'aedo' ? r.pause : 0,
      size: blob.size,
      usedAt: Date.now(),
      keep: r.keep ? 1 : 0,
    };
    try {
      await putClip(c);
      if (++sinceTrim > 40) {
        sinceTrim = 0;
        void trimAudio(settings.get().audioLimitMb * 1e6);
      }
    } catch (e) {
      // Playing still works with a full disk; saving for offline listening does not.
      if (r.keep) throw e;
    }
    return c;
  })();
  pending.set(key, job);
  try {
    return await job;
  } finally {
    pending.delete(key);
  }
}

export const isSaved = (doc: string, v: VoiceRef, text: string, pause: number, to?: string) => hasClip(clipKey(doc, v, text, pause, to)).catch(() => false);
/** Seconds it lasts, if it has been made. */
export const lasts = async (key: string) => (fresh.get(key) ?? (await getClip(key).catch(() => undefined)))?.duration;
