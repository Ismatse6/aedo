import { isNative, native } from './native';
import { Store, useStore } from './store';
import { LOOKS, varsOf, type Look, type Real } from './themes';
import type { FootMode, LibraryView, ServerConfig, VoiceRef } from './types';

/** Every theme has the same tones. */
export type Tone = 'system' | 'light' | 'papyrus' | 'dark' | 'night';

export interface Settings {
  uiLang: 'en' | 'es';
  /** The tone. It has kept the name it had when there was only one theme. */
  theme: Tone;
  /** The theme, and those the person has made or brought. */
  look: string;
  looks: Look[];
  font: 'serif' | 'sans' | 'system';
  fontSize: number;
  lineHeight: number;
  width: 'narrow' | 'normal' | 'wide';
  justify: boolean;
  rate: number;
  /** Where the voice goes on after a pause: at the same point, some seconds before, or from the beginning of the sentence or of the paragraph. */
  onResume: 'exact' | 'back' | 'sentence' | 'block';
  /** Those seconds, as they are heard. */
  backSeconds: number;
  highlightWords: boolean;
  autoScroll: boolean;
  skipCitations: boolean;
  skipUrls: boolean;
  skipParens: boolean;
  /** The bibliography at the end of a paper. */
  skipRefs: boolean;
  /** The footnotes of books, and those of everything else. */
  footBooks: FootMode;
  footPapers: FootMode;
  footWhen: 'block' | 'sentence';
  /** Those that only say where something comes from. */
  skipCites: boolean;
  /** The voice that reads them in each language, as `engine|id`. Without one, it is chosen to be unlike the narrator. */
  footVoices: Record<string, string>;
  /** Voice remembered for each language. */
  voices: Record<string, VoiceRef>;
  /** What the server chose by itself for each language, to find its saved audio when it is off. */
  lastVoices: Record<string, VoiceRef>;
  /** Go on with a voice of this device when the server does not answer. */
  standIn: boolean;
  /** The voice of this device chosen for that, for each language. */
  standInVoices: Record<string, VoiceRef>;
  /** Look books up in Open Library to complete their cards and suggest others. */
  catalog: boolean;
  /** On Android, look once a day for a new version and say it in a notice. */
  updateNotices: boolean;
  /** What is added here is also uploaded to the server. */
  autoShare: boolean;
  /** And there, only the person sees it. */
  shareMine: boolean;
  /** How the library of this device looks. */
  library: LibraryView & { resume: boolean; tips: boolean };
  /** How the person signs the notes that others can read. */
  noteName: string;
  servers: ServerConfig[];
  activeServer: string | null;
  audioLimitMb: number;
  onboarded: boolean;
  volume: number;
}

export const DEFAULTS: Settings = {
  uiLang: 'en',
  theme: 'system',
  look: 'aedo',
  looks: [],
  font: 'serif',
  fontSize: 20,
  lineHeight: 1.65,
  width: 'normal',
  justify: false,
  rate: 1,
  onResume: 'back',
  backSeconds: 5,
  highlightWords: true,
  autoScroll: true,
  skipCitations: true,
  skipUrls: true,
  skipParens: false,
  skipRefs: true,
  footBooks: 'other',
  footPapers: 'off',
  footWhen: 'block',
  skipCites: true,
  footVoices: {},
  voices: {},
  lastVoices: {},
  standIn: true,
  standInVoices: {},
  catalog: true,
  updateNotices: true,
  autoShare: false,
  shareMine: false,
  library: { group: 'none', sort: 'recent', layout: 'covers', resume: true, tips: true },
  noteName: '',
  servers: [],
  activeServer: null,
  audioLimitMb: 500,
  onboarded: false,
  volume: 1,
};

const KEY = 'aedo.settings';

/** Settings saved by an earlier version may lack some, or have a language that no longer exists. */
export function clean(s: Partial<Settings>): Settings {
  const looks = Array.isArray(s.looks) ? s.looks.filter((l) => l?.id && (l.light || l.dark)) : [];
  return { ...DEFAULTS, ...s, looks, library: { ...DEFAULTS.library, ...s.library }, uiLang: s.uiLang === 'es' ? 'es' : 'en' };
}

function load(): Settings {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>);
  } catch {
    return DEFAULTS;
  }
}

export const settings = new Store<Settings>(load());
settings.subscribe(() => {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings.get()));
  } catch {
    /* private window: the settings last until the page is closed */
  }
});
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === KEY && e.newValue) settings.set(clean(JSON.parse(e.newValue) as Settings));
  });

export const useSettings = <R>(pick: (s: Settings) => R) => useStore(settings, pick);

export const activeServer = (s: Settings) => s.servers.find((x) => x.id === s.activeServer) ?? s.servers[0] ?? null;

const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

export const looksOf = (s: Settings) => [...LOOKS, ...s.looks];
export const lookOf = (s: Settings) => looksOf(s).find((l) => l.id === s.look) ?? LOOKS[0];
export const realTone = (t: Tone): Real => (t === 'system' ? (dark?.matches ? 'dark' : 'light') : t);

/** The colours that the page puts on before the app starts, so that it does not open in those of another theme. */
const LOOK_KEY = 'aedo.look';
let worn = '';
export function applyTheme() {
  const s = settings.get();
  const look = lookOf(s);
  const real = realTone(s.theme);
  const root = document.documentElement;
  const now = `${real} ${JSON.stringify(look)}`;
  if (now === worn) return;
  worn = now;
  root.dataset.theme = real;
  for (const k of [...root.style].filter((x) => x.startsWith('--'))) root.style.removeProperty(k);
  // The first theme lives in the style sheet.
  const vars = look === LOOKS[0] ? null : (Object.fromEntries((['light', 'papyrus', 'dark', 'night'] as const).map((t) => [t, varsOf(look, t)])) as Record<Real, Record<string, string>>);
  for (const [k, v] of Object.entries(vars?.[real] ?? {})) root.style.setProperty(k, v);
  try {
    if (vars) localStorage.setItem(LOOK_KEY, JSON.stringify(vars));
    else localStorage.removeItem(LOOK_KEY);
  } catch {
    /* private window */
  }
  requestAnimationFrame(() => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
    if (isNative) void native.background({ color: bg.length === 4 ? bg.replace(/[^#]/g, '$&$&') : bg });
  });
}
if (typeof document !== 'undefined') {
  dark?.addEventListener('change', applyTheme);
  settings.subscribe(applyTheme);
}
