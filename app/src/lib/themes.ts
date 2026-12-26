import type { Tone } from './settings';

/**
 * A theme says a few colours for the day and for the night, and the rest comes out of them: the surfaces, the lines,
 * the soft inks and the shades of the voice. If it only has one half, the other is worked out. Whatever colours it
 * brings, they are moved until the text can be read.
 */
export interface Side {
  bg: string;
  ink: string;
  accent: string;
  /** The shading of what the voice is reading. */
  mark?: string;
  note?: string;
  theirs?: string;
  good?: string;
  bad?: string;
}
export interface Look {
  id: string;
  name: string;
  light?: Side;
  dark?: Side;
}

const side = (bg: string, ink: string, accent: string, mark: string, note: string, theirs: string, good?: string, bad?: string): Side =>
  Object.fromEntries(Object.entries({ bg, ink, accent, mark, note, theirs, good, bad }).filter(([, v]) => v).map(([k, v]) => [k, `#${v}`])) as unknown as Side;

/** The first one is in the style sheet, tuned by hand. Here it only serves to paint its sample. */
export const LOOKS: Look[] = [
  { id: 'aedo', name: 'Aedo', light: side('ffffff', '1b161a', '6d1436', 'ffc94d', '1c7078', '74569c'), dark: side('171418', 'f1ecf0', 'f2a9be', 'ffc94d', '74c6cb', 'b9a0dc') },
  { id: 'aegean', name: 'Egeo', light: side('ffffff', '10212e', '0f5f8a', 'ffd166', '1f7a5c', '7a4fa0'), dark: side('0f1a22', 'e6eff5', '8fc4e8', 'ffc94d', '7fd0b0', 'c0a5e6') },
  { id: 'olive', name: 'Olivar', light: side('fbfcf7', '1f2417', '4d6118', 'f2c94c', '1c7078', '7a4f8f'), dark: side('161a12', 'ecf0e2', 'c5d38a', 'f0c04a', '74c6cb', 'c3a3dc') },
  { id: 'ink', name: 'Tinta', light: side('ffffff', '111111', '222222', 'b4b4b4', '1c7078', '74569c'), dark: side('121212', 'eeeeee', 'f0f0f0', '9a9a9a', '74c6cb', 'b9a0dc') },
  { id: 'catppuccin', name: 'Catppuccin', light: side('eff1f5', '4c4f69', '8839ef', 'df8e1d', '179299', 'ea76cb', '40a02b', 'd20f39'), dark: side('1e1e2e', 'cdd6f4', 'cba6f7', 'f9e2af', '94e2d5', 'f5c2e7', 'a6e3a1', 'f38ba8') },
  { id: 'rose-pine', name: 'Rosé Pine', light: side('faf4ed', '575279', 'b4637a', 'ea9d34', '286983', '907aa9', '56949f', 'b4637a'), dark: side('191724', 'e0def4', 'ebbcba', 'f6c177', '9ccfd8', 'c4a7e7', '9ccfd8', 'eb6f92') },
  { id: 'gruvbox', name: 'Gruvbox', light: side('fbf1c7', '3c3836', 'af3a03', 'd79921', '427b58', '8f3f71', '79740e', '9d0006'), dark: side('282828', 'ebdbb2', 'fe8019', 'fabd2f', '8ec07c', 'd3869b', 'b8bb26', 'fb4934') },
  { id: 'everforest', name: 'Everforest', light: side('fdf6e3', '5c6a72', '8da101', 'dfa000', '35a77c', 'df69ba', '8da101', 'f85552'), dark: side('2d353b', 'd3c6aa', 'a7c080', 'dbbc7f', '83c092', 'd699b6', 'a7c080', 'e67e80') },
  { id: 'nord', name: 'Nord', light: side('eceff4', '2e3440', '5e81ac', 'ebcb8b', '8fbcbb', 'b48ead', 'a3be8c', 'bf616a'), dark: side('2e3440', 'eceff4', '88c0d0', 'ebcb8b', '8fbcbb', 'b48ead', 'a3be8c', 'bf616a') },
  { id: 'tokyo-night', name: 'Tokyo Night', light: side('e1e2e7', '343b58', '2e7de9', 'e0af68', '007197', '9854f1', '587539', 'f52a65'), dark: side('1a1b26', 'c0caf5', '7aa2f7', 'e0af68', '7dcfff', 'bb9af7', '9ece6a', 'f7768e') },
];

// Colour, in plain sRGB: a whole library is not worth it for this

type Rgb = [number, number, number];
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
/** `k` of the second one. */
export const mix = (a: string, b: string, k: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return hex(x.map((v, i) => v + (y[i] - v) * k) as Rgb);
};
const light = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
export const isDark = (h: string) => light(h) < 0.18;

/** The same colour, darker or lighter until it is read well on all of these. */
function legible(c: string, on: string[], least = 4.5) {
  const to = isDark(on[0]) ? '#ffffff' : '#000000';
  for (let k = 0; k < 1; k += 0.03) {
    const x = mix(c, to, k);
    if (on.every((o) => contrast(x, o) >= least)) return x;
  }
  return to;
}
/** How strong a shade can be without hiding the text on it. */
function strength(bg: string, c: string, ink: string, k: number) {
  while (k > 0.04 && contrast(mix(bg, c, k), ink) < 4.6) k -= 0.03;
  return k;
}

const BLACK = '#000000';
const WHITE = '#ffffff';

/** The half that a theme does not bring. */
function other(s: Side, dark: boolean): Side {
  return dark ? { ...s, bg: mix('#131315', s.accent, 0.07), ink: mix('#efeff1', s.bg, 0.3) } : { ...s, bg: mix(WHITE, s.accent, 0.04), ink: mix('#17171a', s.bg, 0.5) };
}

export type Real = Exclude<Tone, 'system'>;
export type Vars = Record<`--${string}`, string>;

export function sideOf(l: Look, tone: Real): Side {
  const dark = tone === 'dark' || tone === 'night';
  const s = (dark ? l.dark : l.light) ?? other((dark ? l.light : l.dark)!, dark);
  if (tone === 'papyrus') return { ...s, bg: mix('#f0e4cb', s.bg, 0.2), ink: mix(s.ink, '#33291c', 0.55) };
  if (tone === 'night') return { ...s, bg: BLACK, ink: mix(s.ink, BLACK, 0.16), accent: mix(s.accent, BLACK, 0.08) };
  return s;
}

/** Every colour of the interface for a theme and a tone. */
export function varsOf(l: Look, tone: Real): Vars {
  const s = sideOf(l, tone);
  const dark = isDark(s.bg);
  const { bg } = s;
  const ink = legible(s.ink, [bg], 7.5);
  const sunken = mix(bg, ink, dark ? 0.1 : 0.065);
  const raised = dark ? mix(bg, ink, 0.07) : mix(bg, WHITE, 0.6);
  const all = [bg, raised, sunken];
  const soft = mix(bg, s.accent, dark ? 0.17 : 0.11);
  const accent = legible(s.accent, [...all, soft]);
  const mark = s.mark ?? '#ffc94d';
  // On paper, a yellow is as light as the page: it goes a little towards amber.
  const warm = tone === 'papyrus' ? mix(mark, '#c87800', 0.3) : mark;
  // The word stands out from its sentence, even where there is little room for both.
  const word = strength(bg, warm, ink, dark ? 0.46 : 0.8);
  const deep = dark ? mix(mix(bg, BLACK, 0.2), s.accent, 0.24) : accent;
  return {
    '--bg': bg,
    '--side': mix(bg, ink, 0.035),
    '--raised': raised,
    '--sunken': sunken,
    '--ink': ink,
    '--ink-2': legible(mix(ink, bg, 0.26), all, 5),
    '--ink-3': legible(mix(ink, bg, 0.4), all),
    '--line': mix(bg, ink, dark ? 0.15 : 0.13),
    '--wine': accent,
    '--wine-ink': dark ? mix(BLACK, accent, 0.12) : WHITE,
    '--wine-soft': soft,
    '--wine-text': accent,
    '--saffron': mix(bg, warm, word * (dark ? 0.5 : 0.42)),
    '--saffron-2': mix(bg, warm, word),
    '--spark': mark,
    '--deep': deep,
    '--deep-ink': dark ? legible(mix(WHITE, s.accent, 0.08), [deep]) : WHITE,
    '--note': legible(s.note ?? '#1c7078', all),
    '--theirs': legible(s.theirs ?? '#74569c', all),
    '--good': legible(s.good ?? '#1f7a4d', all),
    '--bad': legible(s.bad ?? '#b3261e', all),
    ...(tone === 'night' && { '--shadow': `0 0 0 1px ${mix(bg, ink, 0.15)}` }),
  };
}

// Those brought from elsewhere

export class BadTheme extends Error {}

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
export function color(v: unknown): string | undefined {
  const m = typeof v === 'string' && HEX.exec(v.trim());
  if (!m) return undefined;
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1].slice(0, 6);
  return `#${h.toLowerCase()}`;
}

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);

/** The names each program gives to the same thing. */
const NAMES: Record<keyof Side, string[]> = {
  bg: ['bg', 'canvas', 'background', 'surface'],
  ink: ['ink', 'text', 'foreground'],
  accent: ['accent', 'cursor', 'blue', 'color4'],
  mark: ['mark', 'warning', 'yellow', 'color3'],
  note: ['note', 'cyan', 'color6'],
  theirs: ['theirs', 'magenta', 'color5'],
  good: ['good', 'success', 'green', 'color2'],
  bad: ['bad', 'error', 'red', 'color1'],
};
function sideIn(...from: unknown[]): Side | undefined {
  const all: Raw = Object.assign({}, ...from.filter(isRaw));
  const s = Object.fromEntries(Object.entries(NAMES).flatMap(([k, names]) => { const c = names.map((n) => color(all[n])).find(Boolean); return c ? [[k, c]] : []; })) as Partial<Side>;
  if (!s.bg) return undefined;
  s.ink ??= isDark(s.bg) ? '#eeeeee' : '#1a1a1a';
  s.accent ??= s.ink;
  return s as Side;
}

/** `clave = "valor"`, which is all that an Omarchy palette has. */
function toml(text: string): Raw {
  const out: Raw = {};
  for (const m of text.matchAll(/^[ \t]*"?([\w-]+)"?[ \t]*=[ \t]*["']([^"'\n]*)["']/gm)) out[m[1]] ??= m[2];
  return out;
}

/** Reads a theme written for Aedo, Omarchy (`colors.toml`) or T3 Code. */
export function readTheme(text: string, fallback = ''): Omit<Look, 'id'> {
  if (text.length > 1_000_000) throw new BadTheme();
  let raw: Raw;
  if (/^\s*\{/.test(text)) {
    try {
      raw = JSON.parse(text) as Raw;
    } catch {
      throw new BadTheme();
    }
  } else raw = toml(text);
  const name = (typeof raw.name === 'string' && raw.name.trim()) || fallback;
  const v = isRaw(raw.variants) ? raw.variants : {};
  const part = (k: 'light' | 'dark') => {
    const own = isRaw(raw[k]) ? raw[k] : undefined;
    const its = isRaw(v[k]) ? v[k] : undefined;
    return own ? sideIn(own) : its && sideIn({ accent: raw.accent }, its, its.colors);
  };
  const sides: Partial<Record<'light' | 'dark', Side>> = { light: part('light'), dark: part('dark') };
  const base = sideIn(raw, raw.colors);
  if (base) sides[isDark(base.bg) ? 'dark' : 'light'] = base;
  // A half that is on the wrong side would leave the night white.
  if (sides.light && isDark(sides.light.bg)) delete sides.light;
  if (sides.dark && !isDark(sides.dark.bg)) delete sides.dark;
  if (!sides.light && !sides.dark) throw new BadTheme();
  return { name: name.slice(0, 40), ...(sides.light && { light: sides.light }), ...(sides.dark && { dark: sides.dark }) };
}

/** Where the palette of an address is. A theme of Omarchy is shared as a repository. */
export function themeUrl(raw: string): { url: string; name: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const [user, repo, kind, ref, ...rest] = u.pathname.split('/').filter(Boolean);
  const nice = (s: string) => decodeURIComponent(s).replace(/\.\w+$/, '').replace(/^omarchy-|-theme$/g, '').replace(/[-_]+/g, ' ').trim().replace(/(^| )\p{L}/gu, (c) => c.toUpperCase());
  if (u.hostname !== 'github.com') return { url: u.href, name: nice(u.pathname.split('/').pop() ?? '') };
  if (!user || !repo) return null;
  const path = kind === 'blob' && rest.length ? `${ref}/${rest.join('/')}` : 'HEAD/colors.toml';
  return { url: `https://raw.githubusercontent.com/${user}/${repo.replace(/\.git$/, '')}/${path}`, name: nice(repo.replace(/\.git$/, '')) };
}

export async function fetchTheme(raw: string): Promise<Omit<Look, 'id'>> {
  const at = themeUrl(raw);
  if (!at) throw new BadTheme();
  const r = await fetch(at.url, { credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => null);
  if (!r?.ok) throw new BadTheme();
  return readTheme(await r.text(), at.name);
}

/** To hand it to someone else, who pastes it in their app. */
export const writeTheme = ({ name, light, dark }: Look) => JSON.stringify({ name, light, dark }, null, 2);
