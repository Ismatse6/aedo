// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { parseHtml } from '../src/lib/parse/html';
import { segmentBlocks, spoken } from '../src/lib/segment';

const long = 'Los aedos cantaban epopeyas acompañándose de un instrumento musical, la cítara, ante quien quisiera escucharlos. '.repeat(6);

describe('artículos de la web', () => {
  it('quita de la Wikipedia lo que no es el artículo', async () => {
    const h = (t: string) => `<div class="mw-heading mw-heading2"><h2>${t}</h2><span class="mw-editsection">[editar]</span></div>`;
    const d = await parseHtml(
      `<html lang="es"><head><title>Aedo - Wikipedia, la enciclopedia libre</title></head><body><h1>Aedo</h1><div id="siteSub">De Wikipedia, la enciclopedia libre</div>
      <div class="mw-parser-output"><table class="infobox"><tr><td>Ficha</td></tr></table><figure><img src="x.jpg"><figcaption>Pie de foto</figcaption></figure>
      <p>${long}</p>${h('Historia')}<p>${long}</p>${h('Repertorio')}<p>${long}</p>${h('Oficio')}<p>${long}</p>
      ${h('Véase también')}<ul><li>Rapsoda</li></ul>${h('Enlaces externos')}<ul><li>Un catálogo</li></ul></div></body></html>`,
      'x',
      true,
    );
    const text = d.chapters.flatMap((c) => c.blocks.map((b) => b.text)).join('\n');
    expect(d.title).toBe('Aedo');
    expect(d.chapters.map((c) => c.title)).toEqual(['', 'Historia', 'Repertorio', 'Oficio']);
    expect(text).not.toMatch(/Ficha|Pie de foto|editar|enciclopedia|Rapsoda|catálogo/);
  });

  it('usa el título sin el nombre de la página y no deja números de nota sueltos', async () => {
    const d = await parseHtml(
      `<html><head><title>Cómo escuchar - La Gaceta</title></head><body><article><h1>Cómo escuchar</h1><p>${long}</p><p>[1]</p><p>${long}</p><p>[</p><p>2] Una nota.</p></article></body></html>`,
      'x',
      true,
    );
    const all = d.chapters.flatMap((c) => c.blocks.map((b) => b.text));
    expect(d.title).toBe('Cómo escuchar');
    expect(all).not.toContain('[1]');
    expect(all).not.toContain('[');
    expect(all.at(-1)).toBe('[2] Una nota.');
  });

  it('lee cada fila de una tabla de una vez y deja las notas de Word', async () => {
    const d = await parseHtml(
      '<h1>Informe</h1><table><tr><td><p>Marzo</p></td><td><p>1.200</p></td></tr></table><p>Fin.</p><ol><li id="footnote-1"><p>Una nota. <a href="#footnote-ref-1">↑</a></p></li></ol>',
      'x',
      false,
    );
    expect(d.chapters[0].blocks.map((b) => b.text)).toEqual(['Informe', 'Marzo · 1.200', 'Fin.']);
  });
});

describe('leyes, código y relleno', () => {
  it('quita el índice de enlaces y divide una ley por sus títulos', async () => {
    const parts = ['TÍTULO I', 'TÍTULO II', 'TÍTULO III'];
    const d = await parseHtml(
      `<html><head><title>BOE-A-1978-31229 Constitución Española.</title></head><body><div id="texto"><div><label>Ir a</label><ul>${parts.map((t, i) => `<li><a href="#t${i}">${t}</a></li><li><a href="#a${i}">Artículo ${i + 1}</a></li>`).join('')}</ul></div>
      ${parts.map((t, i) => `<div id="t${i}"><p>[Bloque ${i}: #t${i}]</p><h4>${t}</h4><h4>De la materia</h4><h5>Artículo ${i + 1}</h5><p>${long}</p><p><a href="#top">Subir</a></p></div>`).join('')}</div></body></html>`,
      'x',
      true,
    );
    expect(d.title).toBe('Constitución Española');
    expect(d.chapters.map((c) => c.title).filter((t) => /TÍTULO/.test(t))).toEqual(parts.map((t) => `${t}. De la materia`));
    expect(d.chapters.flatMap((c) => c.blocks.map((b) => b.text)).join('\n')).not.toMatch(/Bloque|Subir|Ir a/);
  });

  it('conserva las líneas del código, no lo lee en voz alta y quita los créditos', async () => {
    const d = await parseHtml(
      `<html><head><title>Un artículo</title></head><body><article><h1>Un artículo</h1><p>Fuente de la imagen, Una Agencia</p><p>${long}</p><p>js</p><pre>let a = 1;\n  b(a);</pre><p>${long}</p><p>Imágenes | Una Agencia</p><p>En La Gaceta | Otra noticia</p></article></body></html>`,
      'x',
      true,
    );
    const blocks = d.chapters.flatMap((c) => c.blocks);
    expect(blocks.map((b) => b.type)).toEqual(['h1', 'p', 'code', 'p']);
    expect(blocks[2].text).toBe('let a = 1;\n  b(a);');
    const o = { skipCitations: true, skipUrls: true, skipParens: false };
    const code = segmentBlocks(blocks).filter((s) => s.block === 2);
    expect(code.map((s) => spoken(s, o)).join('')).toBe('');
    expect(spoken(code[0], { ...o, skipUrls: false })).not.toBe('');
    expect(spoken(segmentBlocks([{ type: 'code', text: 'Dear friend, I am writing to you from the coast.' }])[0], o)).not.toBe('');
  });
});
