import { deviceSpeech } from './device';
import { isNative } from './native';
import { speech } from './server';
import { serverOf } from './speech';
import { Store } from './store';
import type { VoiceRef } from './types';
import { baseLang } from './lang';
import { pause } from './player';

const SAMPLE: Record<string, string> = {
  es: 'Cuéntame, Musa, la historia del hombre de muchos senderos, que anduvo errante muy mucho.',
  en: 'Tell me, O Muse, of that ingenious hero who travelled far and wide.',
  fr: 'Ô Muse, conte-moi l’aventure de l’inventif, celui qui erra si longtemps.',
  it: 'Musa, quell’uom di multiforme ingegno dimmi, che molto errò.',
  pt: 'Fala-me, Musa, do homem astuto que tanto vagueou.',
  de: 'Sage mir, Muse, die Taten des vielgewanderten Mannes.',
  el: 'Άνδρα μοι έννεπε, Μούσα, πολύτροπον.',
  ja: '歌え、詩の女神よ。長く旅をした男の物語を。',
  zh: '缪斯，请为我讲述那位历经漂泊的英雄。',
};

export const preview = new Store<{ key: string | null; loading: boolean }>({ key: null, loading: false });
export const voiceKey = (v: VoiceRef) => `${v.source}/${v.engine}/${v.id}`;

let el: HTMLAudioElement | null = null;
let ctl = new AbortController();
const cache = new Map<string, string>();

export function stopPreview() {
  ctl.abort();
  el?.pause();
  if (typeof speechSynthesis !== 'undefined' && preview.get().key?.startsWith('device/')) speechSynthesis.cancel();
  preview.set({ key: null, loading: false });
}

export async function playPreview(v: VoiceRef, lang: string) {
  const key = voiceKey(v);
  if (preview.get().key === key) return stopPreview();
  stopPreview();
  pause();
  const text = SAMPLE[baseLang(lang)] ?? SAMPLE.en;
  preview.set({ key, loading: true });
  const done = () => preview.get().key === key && preview.set({ key: null, loading: false });
  if (v.source === 'device' && !isNative) {
    const u = new SpeechSynthesisUtterance(text);
    const sv = speechSynthesis.getVoices().find((x) => x.voiceURI === v.id);
    if (sv) [u.voice, u.lang] = [sv, sv.lang];
    u.onend = u.onerror = done;
    speechSynthesis.speak(u);
    return preview.set({ loading: false });
  }
  const server = serverOf(v);
  if (!server && v.source !== 'device') return done();
  el ??= new Audio();
  const mine = (ctl = new AbortController());
  const id = `${key}/${baseLang(lang)}`;
  try {
    let url = cache.get(id);
    if (!url) {
      url = URL.createObjectURL(!server ? new Blob([(await deviceSpeech(text, v.id, v.lang, 0)).data], { type: 'audio/wav' }) : await speech(server, { text, voice: v.id, engine: v.engine, lang, priority: 0 }, mine.signal));
      cache.set(id, url);
    }
    if (mine.signal.aborted) return;
    el.src = url;
    el.onended = done;
    await el.play();
    preview.set({ loading: false });
  } catch (e) {
    if (mine.signal.aborted) return;
    done();
    throw e;
  }
}
