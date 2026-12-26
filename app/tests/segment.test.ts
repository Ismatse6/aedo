import { describe, expect, it } from 'vitest';
import { detectLang } from '../src/lib/lang';
import { divideHuge, rest, segmentBlocks, speakable, splitSentences, wordTimeline } from '../src/lib/segment';

const cut = (t: string, l = 'es') => splitSentences(t, l).map(([a, b]) => t.slice(a, b));
const all = { skipCitations: true, skipUrls: true, skipParens: false };

describe('pausas', () => {
  it('respira más entre párrafos y tras un título, y poco dentro de una frase partida', () => {
    const blocks = [{ type: 'h2' as const, text: 'Canto primero' }, { type: 'p' as const, text: `Aquel hombre volvió a su casa después de muchos años de viaje. ${'Y siguió andando por la orilla del mar, '.repeat(20)}hasta el final.` }, { type: 'p' as const, text: 'Nadie lo reconoció.' }];
    const segs = segmentBlocks(blocks);
    const r = segs.map((_, i) => rest(segs, i, blocks));
    expect(r[0]).toBe(0.7);
    expect(r[1]).toBe(0.18);
    expect(r[2]).toBeLessThan(0.05);
    expect(r.at(-2)).toBe(0.5);
    expect(r.at(-1)).toBe(1.2);
  });
});

describe('splitSentences', () => {
  it('separa frases y conserva los signos', () => {
    expect(cut('El heraldo entró en el salón con el anciano. ¿Quién era aquel hombre sin nombre? Nadie se atrevió a preguntarlo aquella noche.')).toEqual([
      'El heraldo entró en el salón con el anciano.',
      '¿Quién era aquel hombre sin nombre?',
      'Nadie se atrevió a preguntarlo aquella noche.',
    ]);
  });
  it('no corta en abreviaturas ni iniciales', () => {
    const t = 'El Dr. García y la Sra. Pérez leyeron a J. R. R. Tolkien durante todo el verano. Después descansaron junto al mar varios días.';
    expect(cut(t)).toHaveLength(2);
    expect(cut('Véase la pág. 14 del informe anual, p. ej. la tabla de resultados del segundo trimestre.')).toHaveLength(1);
    expect(cut('Los datos de Smith et al. (2020) confirman lo que ya se sabía sobre el asunto.')).toHaveLength(1);
  });
  it('sí corta después de etc. cuando empieza otra frase', () => {
    expect(cut('Compraron pan, vino, aceite, higos, queso, etc. Luego volvieron andando a casa por la costa.')).toHaveLength(2);
  });
  it('no corta decimales', () => {
    expect(cut('El valor subió un 3.14 por ciento en el último año según el informe.')).toHaveLength(1);
  });
  it('une las frases muy cortas', () => {
    expect(cut('No. Nunca. Jamás volvería a embarcarse después de aquella tormenta.')).toHaveLength(1);
  });
  it('divide las frases larguísimas sin perder texto', () => {
    const t = Array.from({ length: 60 }, (_, i) => `palabra${i}`).join(' ') + ', ' + 'y siguió contando sin parar '.repeat(20) + 'hasta el final.';
    const parts = cut(t);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(355);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(t.replace(/\s+/g, ' '));
  });
  it('no parte un carácter por la mitad y aprovecha la puntuación china', () => {
    for (const text of ['😀'.repeat(300), `a${'😀'.repeat(300)}`]) {
      const pieces = splitSentences(text).map(([a, b]) => text.slice(a, b));
      expect(pieces.join('')).toBe(text);
      expect(pieces.length).toBeGreaterThan(1);
      // Throws with half a character.
      for (const p of pieces) expect(() => encodeURIComponent(p)).not.toThrow();
    }
    const zh = `${'字'.repeat(200)}，${'字'.repeat(200)}。`;
    expect(splitSentences(zh, 'zh')[0]).toEqual([0, 201]);
  });

  it('nunca pierde letras', () => {
    const t = '  «¿Vienes?», dijo él.   Ella calló…  ¡Y se fue!  Fin. ';
    expect(cut(t).join('').replace(/\s/g, '')).toBe(t.replace(/\s/g, ''));
  });
});

describe('speakable', () => {
  it('quita citas numéricas y de autor', () => {
    expect(speakable('Funciona bien [12, 14–16] según otros (García y López, 2019).', all)).toBe('Funciona bien según otros.');
    expect(speakable('Así fue (véase Pérez, 2001, p. 14) siempre.', all)).toBe('Así fue siempre.');
  });
  it('respeta paréntesis normales', () => {
    expect(speakable('Llegó tarde (como siempre) a casa.', all)).toBe('Llegó tarde (como siempre) a casa.');
    expect(speakable('Llegó tarde (como siempre) a casa.', { ...all, skipParens: true })).toBe('Llegó tarde a casa.');
  });
  it('quita enlaces y restos sin letras', () => {
    expect(speakable('Más en https://ejemplo.com/a?b=1, gracias.', all)).toBe('Más en, gracias.');
    expect(speakable('Ashish Vaswani∗ Google Brain avaswani@google.com noam@google.com', all)).toBe('Ashish Vaswani Google Brain');
    expect(speakable('Ana Ruiz, Luis Gil {ana,luis}@uni.edu', all)).toBe('Ana Ruiz, Luis Gil');
    expect(speakable('ana@uni.edu, luis@uni.edu', all)).toBe('');
    expect(speakable('Escríbeme a ana@uni.edu.', all)).toBe('Escríbeme a ana@uni.edu.');
    expect(speakable('Escribe a ana@uni.edu para saber más.', all)).toBe('Escribe a ana@uni.edu para saber más.');
    expect(speakable('Mide 40 km² según el informe² · Fin', all)).toBe('Mide 40 km² según el informe, Fin');
    expect(speakable('* * *', all)).toBe('');
    expect(speakable('........ 14', all)).toBe('14');
  });
});

describe('divideHuge', () => {
  const words = (t: string) => t.split(/\s+/).filter(Boolean);
  it('parte los párrafos descomunales donde acaba una frase, sin perder nada', () => {
    const text = 'Cantó el aedo toda la noche, y nadie quiso marcharse. ¿Quién podría? '.repeat(400).trim();
    const out = divideHuge([{ type: 'li', text }]);
    expect(out.length).toBeGreaterThan(20);
    expect(out.flatMap((b) => words(b.text))).toEqual(words(text));
    expect(out.every((b) => /[.?]$/.test(b.text) && b.text.length < 1500)).toBe(true);
    expect(out.slice(0, 2).map((b) => b.type)).toEqual(['li', 'p']);
  });
  it('también si no hay ni un punto, y deja en paz lo normal, el código y los PDF', () => {
    const text = 'palabra '.repeat(2000).trim();
    const out = divideHuge([{ type: 'p', text }]);
    expect(out.length).toBeGreaterThan(3);
    expect(out.flatMap((b) => words(b.text))).toEqual(words(text));
    const same = [{ type: 'p' as const, text: 'Corto.' }, { type: 'code' as const, text }, { type: 'p' as const, text, lines: [] }];
    expect(divideHuge(same)).toEqual(same);
  });
});

describe('wordTimeline', () => {
  it('reparte las palabras en orden de 0 a 1', () => {
    const w = wordTimeline('Hola, mundo entero.');
    expect(w).toHaveLength(3);
    expect(w[0].t0).toBe(0);
    expect(w[2].t1).toBeCloseTo(1);
    for (let i = 1; i < w.length; i++) expect(w[i].t0).toBeGreaterThanOrEqual(w[i - 1].t1);
  });
});

describe('detectLang', () => {
  it('distingue idiomas', () => {
    expect(detectLang('En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo')).toBe('es');
    expect(detectLang('It was the best of times, it was the worst of times, it was the age of wisdom')).toBe('en');
    expect(detectLang('Longtemps, je me suis couché de bonne heure. Parfois, à peine ma bougie éteinte, mes yeux se fermaient si vite que je n’avais pas le temps de me dire', 'es')).toBe('fr');
    expect(detectLang('123', 'es')).toBe('es');
  });
});
