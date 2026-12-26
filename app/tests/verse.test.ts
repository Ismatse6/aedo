// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { parseText } from '../src/lib/parse';
import { parseHtml } from '../src/lib/parse/html';
import { segmentBlocks, speakable } from '../src/lib/segment';

const VERSES = ['Volverán las oscuras golondrinas', 'En tu balcón sus nidos a colgar,', 'Y otra vez con el ala a sus cristales', 'Jugando llamarán.'];

it('conserva los versos sin partir la frase', async () => {
  for (const d of [parseText(VERSES.join('\n') + '\n\nOtro párrafo.', 'x'), await parseHtml(`<p>${VERSES.join('<br/>\n')}</p><p>Otro párrafo.</p>`, 'x', false)]) {
    const blocks = d.chapters[0].blocks;
    expect(blocks[0].text).toBe(VERSES.join('\n'));
    const segs = segmentBlocks(blocks, 'es');
    expect(segs).toHaveLength(2);
    expect(speakable(segs[0].text, { skipCitations: true, skipUrls: true, skipParens: false })).toBe(VERSES.join(' '));
  }
});

it('no conserva los saltos que solo cortan un párrafo', async () => {
  const long = 'Una frase que ocupa toda la línea y que el programa ha cortado al llegar al margen derecho de la página.';
  expect((await parseHtml(`<p>${long}<br>${long}</p>`, 'x', false)).chapters[0].blocks[0].text).toBe(`${long} ${long}`);
  const wrapped = 'Este texto lo ha cortado un programa cada setenta letras, como hacen\nmuchos correos antiguos, y por eso se vuelve a unir en un solo\npárrafo.';
  expect(parseText(`${wrapped}\n\n${wrapped}`, 'x').chapters[0].blocks[0].text).not.toContain('\n');
});
