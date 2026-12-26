import { describe, expect, it } from 'vitest';
import { clipKey, hash } from '../src/lib/clips';
import { frames, index, tag } from '../src/lib/mp3';
import { normalizeUrl, parsePairLink } from '../src/lib/server';
import { decodeText, kindOf, parseText } from '../src/lib/parse';

describe('direcciones', () => {
  it('completa lo que falta', () => {
    expect(normalizeUrl('192.168.1.20:7333')).toBe('http://192.168.1.20:7333');
    expect(normalizeUrl('torre.local:7333/')).toBe('http://torre.local:7333');
    expect(normalizeUrl('torre.tail1234.ts.net')).toBe('https://torre.tail1234.ts.net');
    expect(normalizeUrl('http://localhost:8880/v1/')).toBe('http://localhost:8880/v1');
    expect(() => normalizeUrl('')).toThrow();
    expect(() => normalizeUrl('http://')).toThrow();
  });
  it('entiende los enlaces de los códigos QR', () => {
    expect(parsePairLink('http://192.168.1.20:7333/#/pair?code=abcd-efgh')).toEqual({ url: 'http://192.168.1.20:7333', code: 'ABCD-EFGH' });
    expect(parsePairLink('https://aedo.app/app/#/pair?code=AAAA-BBBB&server=https%3A%2F%2Fx.trycloudflare.com')).toEqual({ url: 'https://x.trycloudflare.com', code: 'AAAA-BBBB' });
    expect(parsePairLink('https://ejemplo.com')).toBeNull();
    expect(parsePairLink('http://a/#/pair?x=1')).toBeNull();
  });
});

describe('archivos', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  it('reconoce el tipo por el contenido antes que por el nombre', () => {
    expect(kindOf('sin-extension', '', bytes('%PDF-1.7'))).toBe('pdf');
    expect(kindOf('libro.epub', '', bytes('PK\x03\x04'))).toBe('epub');
    expect(kindOf('notas.md', '', bytes('# Hola'))).toBe('markdown');
    expect(kindOf('foto.png', 'image/png', bytes('\x89PNG'))).toBeNull();
  });
  it('lee textos antiguos de Windows', () => {
    expect(decodeText(new Uint8Array([0x63, 0x61, 0xf1, 0x61]).buffer)).toBe('caña');
    expect(decodeText(bytes('caña').buffer as ArrayBuffer)).toBe('caña');
  });
  it('une líneas partidas y encuentra capítulos', () => {
    const d = parseText('Capítulo 1\n\nEn un lugar de la\nMancha, de cuyo nom-\nbre no quiero acordarme.\n\nCapítulo 2\n\nOtra cosa.', 'Quijote');
    expect(d.chapters.map((c) => c.title)).toEqual(['Capítulo 1', 'Capítulo 2']);
    expect(d.chapters[0].blocks[1].text).toBe('En un lugar de la Mancha, de cuyo nombre no quiero acordarme.');
  });
});

describe('audio guardado', () => {
  const v = { source: 's', engine: 'e', id: 'v', name: '', lang: '' };
  it('distingue voz, texto y pausa', () => {
    const keys = new Set([clipKey('d', v, 'a', 0), clipKey('d', v, 'b', 0), clipKey('d', v, 'a', 0.5), clipKey('d', { ...v, id: 'w' }, 'a', 0), clipKey('d', { ...v, engine: 'f' }, 'a', 0)]);
    expect(keys.size).toBe(5);
    expect(hash('x')).toBe(hash('x'));
  });
  it('deja solo el sonido y cuenta lo que dura', () => {
    const id3 = [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 3, 9, 9, 9];
    // 24 kHz, 64 kbps: 192 bytes and 24 ms per frame.
    const f = (mark = '') => [0xff, 0xf3, 0x84, 0xc4, ...Array.from({ length: 188 }, (_, i) => mark.charCodeAt(i) || 0)];
    const out = frames(new Uint8Array([...id3, ...f('Xing'), ...f(), ...f()]));
    expect(out.data.length).toBe(384);
    expect(out.seconds).toBeCloseTo(0.048);
    const x = index(out.data, out.count, [[0.024, 192], [0.048, 384]]);
    // It is a valid frame, recognised and left out when read again.
    expect(frames(new Uint8Array([...x, ...out.data]))).toEqual(out);
  });
  it('escribe título y capítulos', () => {
    const b = tag({ title: 'Odisea', artist: 'Homero', note: 'Voz sintética', seconds: 9, marks: [{ title: 'Canto I', start: 0, end: 4 }, { title: 'Canto II', start: 4, end: 9 }] });
    const s = new TextDecoder('latin1').decode(b);
    expect(s.slice(0, 3)).toBe('ID3');
    expect((b[6] << 21) + (b[7] << 14) + (b[8] << 7) + b[9]).toBe(b.length - 10);
    expect(s.match(/CHAP/g)).toHaveLength(2);
    expect(s).toContain('TPE1');
    // Whoever receives the file can know that nobody recorded it.
    const at = s.indexOf('COMM');
    const size = new DataView(b.buffer, b.byteOffset).getUint32(at + 4);
    expect(s.slice(at + 10, at + 14)).toBe('\x01und');
    expect(new TextDecoder('utf-16le').decode(b.slice(at + 20, at + 10 + size))).toBe('Voz sintética');
  });
});
