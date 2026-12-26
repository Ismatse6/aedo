// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { kindOf, parseFile } from '../src/lib/parse';

const texts = async (f: File) => {
  const { kind, doc } = await parseFile(f);
  return { kind, doc, chapters: doc.chapters.map((c) => [c.title, ...c.blocks.map((b) => `${b.type} ${b.text}`)]) };
};

describe('documentos de oficina', () => {
  it('explica qué hacer con un documento de Office antiguo', async () => {
    const f = (name: string) => new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])], name);
    await expect(parseFile(f('viejo.doc'))).rejects.toMatchObject({ problem: 'old' });
    await expect(parseFile(f('secreto.docx'))).rejects.toMatchObject({ problem: 'password' });
  });

  it('lee RTF con sus acentos, símbolos, títulos y tablas', async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Calibri;}}{\stylesheet{\s1\sb480\b heading 2;}}{\*\generator Riched20;}\pard\outlinelevel0 Cap\'edtulo uno\par
\pard\plain \s1 Primera parte\par
\pard Un ni\'f1o pag\'f3 3 \u8364? y dijo \ldblquote hola\rdblquote .{\footnote Una nota.}\par
\trowd Marzo\cell 12\cell\row \pard Llaves \{as\'ed\}\par}`;
    const r = await texts(new File([rtf], 'carta.rtf'));
    expect(r.kind).toBe('rtf');
    expect(r.doc.title).toBe('Capítulo uno');
    expect(r.chapters).toEqual([['', 'h1 Capítulo uno', 'h2 Primera parte', 'p Un niño pagó 3 € y dijo “hola”.', 'p Marzo · 12', 'p Llaves {así}']]);
  });

  it('entiende los alfabetos de cada tipo de letra de un RTF', async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fcharset0 A;}{\f1\froman\fcharset238 B;}{\f2\fcharset128 C;}}Ni\'f1o {\f1 \'c8l\'e1nek} {\f2\'93\'fa\'96\'7b} \'e9l\par}`;
    expect((await texts(new File([rtf], 'x.rtf'))).chapters).toEqual([['', 'p Niño Článek 日本 él']]);
  });

  it('reconoce el tipo también sin extensión', () => {
    const pk = new Uint8Array([0x50, 0x4b, 3, 4]);
    expect(kindOf('x', 'application/vnd.oasis.opendocument.text', pk)).toBe('odt');
    expect(kindOf('x', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pk)).toBe('pptx');
    expect(kindOf('x', '', new TextEncoder().encode('{\\rtf1'))).toBe('rtf');
  });
});
