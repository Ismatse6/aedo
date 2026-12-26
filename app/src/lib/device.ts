import { t } from './i18n';
import { baseLang } from './lang';
import { isNative, native, takeFile } from './native';
import { Store } from './store';
import type { Voice } from './types';

/**
 * The voices that phones and computers already have. They are the starting point for whoever has no
 * server, and take over when the server cannot be reached.
 */
export const deviceVoices = new Store<{ list: Voice[]; asked: boolean }>({ list: [], asked: false });

const canSpeak = () => isNative || typeof speechSynthesis !== 'undefined';

function fromBrowser(): Voice[] {
  // Those that work without internet go first, and among them the one the system prefers.
  return [...speechSynthesis.getVoices()]
    .sort((a, b) => Number(b.localService) - Number(a.localService) || Number(b.default) - Number(a.default))
    .map((v) => ({
      engine: 'device',
      id: v.voiceURI,
      name: v.name.replace(/^(?:Microsoft|Google)\s+/, '').replace(/\s*(?:Online \(Natural\))?\s*-\s*.+$/, ''),
      lang: v.lang.replace('_', '-'),
      native: true,
      network: !v.localService,
    }));
}

/** Android gives its voices codes such as "es-es-x-eea-local": a number says more. */
async function fromAndroid(): Promise<Voice[]> {
  const { voices } = await native.voices();
  const count = new Map<string, number>();
  return voices
    .sort((a, b) => Number(a.network) - Number(b.network) || b.quality - a.quality || a.id.localeCompare(b.id))
    .map((v) => {
      const n = (count.get(v.lang) ?? 0) + 1;
      count.set(v.lang, n);
      return { engine: 'device', id: v.id, name: t('voiceN', { n }), lang: v.lang, native: true, network: v.network };
    });
}

let asking: Promise<void> | null = null;

/** Finds out which voices there are. Browsers often answer "none" at first and tell the truth a moment later. */
export function loadDeviceVoices(): Promise<void> {
  if (!canSpeak()) return Promise.resolve();
  asking ??= (async () => {
    if (isNative) {
      const list = await fromAndroid().catch(() => []);
      deviceVoices.set({ list, asked: true });
      if (!list.length) asking = null;
      return;
    }
    const update = () => deviceVoices.set({ list: fromBrowser(), asked: true });
    update();
    speechSynthesis.addEventListener?.('voiceschanged', update);
    for (let i = 0; i < 15 && !deviceVoices.get().list.length; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (speechSynthesis.getVoices().length) update();
    }
  })();
  return asking;
}

/** Best voice on this device for a language: the user's own country first. */
export function bestDeviceVoice(lang: string): Voice | undefined {
  const fit = deviceVoices.get().list.filter((v) => baseLang(v.lang) === baseLang(lang));
  const home = typeof navigator === 'undefined' ? [] : navigator.languages.map((l) => l.toLowerCase());
  const offline = fit.filter((v) => !v.network);
  const from = offline.length ? offline : fit;
  return from.find((v) => home.includes(v.lang.toLowerCase())) ?? from[0];
}

/** Adds silence to the end of a WAV. */
export function padWav(data: ArrayBuffer, seconds: number): { data: ArrayBuffer; seconds: number } {
  const v = new DataView(data);
  if (data.byteLength < 44 || v.getUint32(0) !== 0x52494646) return { data, seconds: 0 };
  let at = 12;
  let bytesPerSecond = 0;
  let align = 2;
  while (at + 8 <= data.byteLength) {
    const id = v.getUint32(at);
    const size = v.getUint32(at + 4, true);
    if (id === 0x666d7420) {
      bytesPerSecond = v.getUint32(at + 16, true);
      align = v.getUint16(at + 20, true) || 2;
    }
    if (id === 0x64617461) {
      const start = at + 8;
      // Written while speaking, the size in the header may still be zero.
      const sound = Math.min(size || Infinity, data.byteLength - start);
      const extra = Math.floor((seconds * bytesPerSecond) / align) * align;
      const out = new Uint8Array(start + sound + extra);
      out.set(new Uint8Array(data, 0, start + sound));
      const o = new DataView(out.buffer);
      o.setUint32(4, out.length - 8, true);
      o.setUint32(at + 4, sound + extra, true);
      return { data: out.buffer, seconds: bytesPerSecond ? (sound + extra) / bytesPerSecond : 0 };
    }
    at += 8 + size + (size % 2);
  }
  return { data, seconds: 0 };
}

/** One sentence said by Android, as audio. A web view cannot speak by itself, and this way everything else works the same. */
export async function deviceSpeech(text: string, voice: string, lang: string, pause: number, now = false): Promise<{ data: ArrayBuffer; seconds: number }> {
  const { path } = await native.synthesize({ text, voice, lang, now });
  return padWav(await (await takeFile(path)).arrayBuffer(), pause);
}
