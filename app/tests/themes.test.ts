import { describe, expect, it } from 'vitest';
import { BadTheme, color, contrast, isDark, LOOKS, readTheme, themeUrl, varsOf, writeTheme, type Look, type Real } from '../src/lib/themes';

const TONES: Real[] = ['light', 'papyrus', 'dark', 'night'];
/** The worst that someone may bring: no contrast at all, or everything loud. */
const ODD: Look[] = [
  { id: 'a', name: 'Gris', light: { bg: '#e0e0e0', ink: '#cccccc', accent: '#dddddd' } },
  { id: 'b', name: 'Chillón', dark: { bg: '#330033', ink: '#ff00ff', accent: '#ffff00', mark: '#ffffff', note: '#330033' } },
  { id: 'c', name: 'Medio', light: { bg: '#8a8a8a', ink: '#777777', accent: '#ff0000', mark: '#000000' } },
];

describe('temas', () => {
  it.each([...LOOKS, ...ODD].flatMap((l) => TONES.map((t) => [l.name, t, l] as const)))('%s, %s: todo se lee', (_n, tone, l) => {
    const v = varsOf(l, tone);
    const min = (a: `--${string}`, on: `--${string}`[], n: number) => on.forEach((o) => expect(contrast(v[a], v[o]), `${a} sobre ${o}`).toBeGreaterThanOrEqual(n));
    min('--ink', ['--bg', '--raised', '--sunken', '--saffron', '--saffron-2'], 4.5);
    for (const k of ['--ink-2', '--ink-3', '--wine-text', '--note', '--theirs', '--bad'] as const) min(k, ['--bg', '--raised', '--sunken'], 4.4);
    min('--wine-text', ['--wine-soft'], 4.4);
    min('--wine-ink', ['--wine'], 4.4);
    min('--deep-ink', ['--deep'], 4.5);
    expect(isDark(v['--bg'])).toBe(tone === 'dark' || tone === 'night');
  });

  it('la frase y la palabra que suenan se distinguen en los que vienen puestos', () => {
    for (const l of LOOKS)
      for (const t of TONES) {
        const v = varsOf(l, t);
        expect(contrast(v['--saffron'], v['--saffron-2']), `${l.name} ${t}`).toBeGreaterThan(1.12);
        expect(contrast(v['--saffron'], v['--bg']), `${l.name} ${t}`).toBeGreaterThan(1.08);
      }
  });

  it('cada tono es distinto dentro de un tema', () => {
    for (const l of LOOKS) expect(new Set(TONES.map((t) => varsOf(l, t)['--bg'])).size).toBe(4);
  });

  it('entiende una paleta de Omarchy', () => {
    const t = readTheme('# Noche\nmode = "dark"\naccent = "#7aa2f7" # azul\nbackground = "#1a1b26"\nforeground = "#a9b1d6"\nyellow = "#e0af68"\nred = "#f7768e"\n', 'Tokio');
    expect(t).toEqual({ name: 'Tokio', dark: { bg: '#1a1b26', ink: '#a9b1d6', accent: '#7aa2f7', mark: '#e0af68', bad: '#f7768e' } });
    // Las de antes numeraban los colores.
    expect(readTheme('background = "#fff"\nforeground="#111"\ncolor3 = "#aa8800"\ncolor4 = "#0000aa"').light).toMatchObject({ bg: '#ffffff', accent: '#0000aa', mark: '#aa8800' });
  });

  it('entiende un tema de T3 Code, con sus dos mitades', () => {
    const t = readTheme(JSON.stringify({ name: 'Musgo', appearance: 'dark', canvas: '#1b201d', accent: '#a3b18a', colors: { text: '#d8d2bf', warning: '#d5bc88' }, variants: { light: { canvas: '#f4f6ef', text: '#222222' } }, css: 'x' }));
    expect(t.name).toBe('Musgo');
    expect(t.dark).toMatchObject({ bg: '#1b201d', ink: '#d8d2bf', accent: '#a3b18a', mark: '#d5bc88' });
    expect(t.light).toMatchObject({ bg: '#f4f6ef', ink: '#222222', accent: '#a3b18a' });
  });

  it('el suyo va y vuelve igual', () => {
    for (const l of LOOKS) expect({ id: l.id, ...readTheme(writeTheme(l)) }).toEqual(l);
  });

  it('lo que no es un tema se rechaza, y nada raro llega a la página', () => {
    for (const x of ['', 'hola', '{', '[]', '{"name":"x"}', 'background = "rojo"', '{"light":{"bg":"url(x)"}}']) expect(() => readTheme(x), x).toThrow(BadTheme);
    expect(color('red;}')).toBeUndefined();
    expect(color('1A2b3c')).toBe('#1a2b3c');
    expect(readTheme('{"canvas":"#000","accent":"javascript:1"}').dark!.accent).toBe('#eeeeee');
  });

  it('encuentra la paleta en un enlace de GitHub', () => {
    expect(themeUrl('https://github.com/ana/omarchy-mar-egeo-theme')).toEqual({ url: 'https://raw.githubusercontent.com/ana/omarchy-mar-egeo-theme/HEAD/colors.toml', name: 'Mar Egeo' });
    expect(themeUrl('https://github.com/ana/temas/blob/main/a/uno.json')!.url).toBe('https://raw.githubusercontent.com/ana/temas/main/a/uno.json');
    expect(themeUrl('http://ejemplo.com/x')).toBeNull();
    expect(themeUrl('nada')).toBeNull();
  });
});
