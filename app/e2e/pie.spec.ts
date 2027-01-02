import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked, type Fake } from './fake';

const NAMES = ['La partida', 'El mar', 'La isla', 'El regreso'];
/** A book of four chapters with a note in its second paragraph, and another that only says where something comes from. */
async function book(length = 60): Promise<Buffer> {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  const ids = [...NAMES.map((_, i) => `c${i}`), 'notas'];
  z.file('c.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>El viaje</dc:title><dc:creator>Nadie</dc:creator><dc:language>es</dc:language></metadata><manifest>${ids.map((c) => `<item id="${c}" href="${c}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${ids.map((c) => `<itemref idref="${c}"/>`).join('')}</spine></package>`);
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`;
  const call = (n: string) => `<sup><a id="r${n}" href="notas.xhtml#n${n}">${n.length}</a></sup>`;
  NAMES.forEach((n, i) =>
    z.file(`c${i}.xhtml`, page(`<h1>${n}</h1>${Array.from({ length }, (_, k) => `<p>En la jornada ${k + 1} de ${n} el viento soplaba con fuerza entre los árboles${k === 1 ? call(`${i}`) : k === 3 ? call(`${i}b`) : ''} y nadie dijo una palabra hasta la noche.</p>`).join('')}`)),
  );
  z.file('notas.xhtml', page(`<h1>Notas</h1>${NAMES.map((n, i) => `<p id="n${i}"><a href="c${i}.xhtml#r${i}">1</a>. Son los cedros que se ven desde el puerto de ${n}.</p><p id="n${i}b"><a href="c${i}.xhtml#r${i}b">2</a>. Ibíd., p. 3${i}.</p>`).join('')}`));
  return z.generateAsync({ type: 'nodebuffer' });
}
/** A book with a single page. */
async function small(body: string): Promise<Buffer> {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  z.file('c.opf', '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>El canto</dc:title><dc:creator>Nadie</dc:creator><dc:language>es</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>');
  z.file('c.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`);
  return z.generateAsync({ type: 'nodebuffer' });
}
const NOTE = 'Son los cedros que se ven desde el puerto de La partida.';

const add = async (page: Page, name: string, buffer: Buffer) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  // A very long one takes its time.
  await expect(page.locator('.sheet').first()).toBeVisible({ timeout: 15000 });
};
/** Paragraphs get their real height as they come into sight, and a tap in that same instant may miss. */
const tap = (what: Locator, then: () => Promise<void>) =>
  expect(async () => {
    await what.click();
    await then();
  }).toPass({ timeout: 10000 });
const start = async (page: Page, o: Partial<Fake> = {}) => {
  const f = await fakeServer(page, { seconds: 0.1, bundle: 200, ...o });
  await linked(page);
  return f;
};
const choose = async (page: Page, mode: string | RegExp) => {
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Notas a pie de página' }).click();
  const d = page.getByRole('dialog', { name: 'Notas a pie de página' });
  await d.getByRole('radio', { name: mode }).check();
  await d.getByRole('button', { name: 'Cerrar' }).click();
};
const play = (page: Page) => page.getByRole('button', { name: 'Escuchar', exact: true }).click();
/** What its card says of the audio of the only document. */
const savedOf = (page: Page) =>
  page.evaluate(() => new Promise<{ foot?: string; done?: boolean; total: number; feet?: { mode: string } }>((ok) => {
    const r = indexedDB.open('aedo');
    r.onsuccess = () => { const q = r.result.transaction('docs').objectStore('docs').getAll(); q.onsuccess = () => { r.result.close(); ok(q.result[0].saved); }; };
  }));
/** As if its documents had been added with a version that threw the notes away. */
const older = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((ok) => {
        const r = indexedDB.open('aedo');
        r.onsuccess = () => {
          const tx = r.result.transaction(['docs', 'content'], 'readwrite');
          const each = (s: string, f: (x: any) => void) => {
            const q = tx.objectStore(s).getAll();
            q.onsuccess = () => q.result.forEach((x) => { f(x); tx.objectStore(s).put(x); });
          };
          each('docs', (d) => delete d.noted);
          each('content', (c) => c.chapters.forEach((x: any) => x.blocks.forEach((b: any) => { delete b.foot; delete b.apart; })));
          tx.oncomplete = () => { r.result.close(); ok(); };
        };
      }),
  );

test('en un libro las lee otra voz, y se ven debajo de su párrafo', async ({ page }) => {
  const f = await start(page);
  await add(page, 'viaje.epub', await book());
  // The one that is only a citation is neither seen nor heard.
  await expect(page.locator('.sheet .foot')).toHaveCount(1);
  await expect(page.locator('.sheet .foot')).toHaveText(`Nota a pie de página ${NOTE}`);
  await play(page);
  await expect(page.locator('.foot .s.on')).toHaveText(NOTE, { timeout: 9000 });
  await expect(page.locator('.sheet > p .s.on')).toContainText('En la jornada 4', { timeout: 9000 });
  const main = f.spoken.find((x) => x.text.includes('jornada 1 '))!.voice;
  expect(f.spoken.filter((x) => x.text === NOTE).map((x) => x.voice)).toEqual([main === 'ef_dora' ? 'em_alex' : 'ef_dora']);
  expect(f.spoken.some((x) => /Nota a pie|Ibíd/.test(x.text))).toBe(false);
});

test('o la misma voz avisando, o nadie, solo en ese libro', async ({ page }) => {
  const f = await start(page);
  await add(page, 'viaje.epub', await book());
  await choose(page, 'Misma voz con aviso');
  await play(page);
  await expect(page.locator('.sheet > p .s.on')).toContainText('En la jornada 4', { timeout: 9000 });
  const voices = new Set(f.spoken.map((x) => x.voice));
  expect(voices.size).toBe(1);
  const said = f.spoken.map((x) => x.text);
  expect(said.indexOf('Nota a pie de página.')).toBeGreaterThan(0);
  expect(said.indexOf(NOTE)).toBeGreaterThan(said.indexOf('Nota a pie de página.'));
  await page.getByRole('button', { name: 'Pausar' }).click();
  await choose(page, 'No leer');
  await expect(page.locator('.sheet .foot')).toHaveCount(0);
  // The place is the same one.
  await expect(page.locator('.s.on')).toContainText(/En la jornada [4-9]/);
});

test('las del final del libro no se leen otra vez, salvo que se pidan', async ({ page }) => {
  const f = await start(page);
  await add(page, 'viaje.epub', await book(5));
  const next = page.getByRole('navigation', { name: 'Índice' }).getByRole('button').last();
  for (const n of NAMES.slice(1))
    await expect(async () => {
      if (!(await page.locator('.sheet').textContent())?.startsWith(n)) await next.click();
      await expect(page.locator('.sheet')).toContainText(n, { timeout: 1000 });
    }).toPass({ timeout: 10000 });
  await play(page);
  await expect(page.getByText('Has terminado')).toBeVisible({ timeout: 15000 });
  expect(f.spoken.filter((x) => x.text.includes('puerto de El regreso')).length).toBe(1);
  expect(f.spoken.some((x) => x.text === 'Notas')).toBe(false);
});

test('una descarga las lleva, y se rehace si cambia cómo se leen', async ({ page }) => {
  const f = await start(page);
  await add(page, 'viaje.epub', await book());
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: /Descargar audio/ }).click();
  const d = page.getByRole('dialog', { name: 'Descargar audio' });
  await d.getByRole('radio', { name: 'Capítulos' }).click();
  await d.getByRole('checkbox', { name: /La partida/ }).check();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado');
  await d.getByRole('button', { name: 'Cerrar' }).click();
  const mark = () => savedOf(page);
  expect(await mark()).toMatchObject({ feet: { mode: 'other' } });
  expect((await mark()).foot).toBeTruthy();
  await choose(page, 'Misma voz con aviso');
  await expect.poll(async () => { const s = await mark(); return s.feet?.mode === 'same' && !!s.done; }, { timeout: 15000 }).toBe(true);
  f.down = true;
  const before = f.spoken.length;
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await play(page);
  await expect(page.locator('.sheet > p .s.on')).toContainText('En la jornada 4', { timeout: 15000 });
  expect(f.spoken.length).toBe(before);
});

test('una traducción descargada las trae también cuando se recuperan', async ({ page }) => {
  await start(page, { turns: ['en', 'es'], turned: 400 });
  const file = await book(6);
  await add(page, 'viaje.epub', file);
  await older(page);
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  await page.getByRole('dialog', { name: 'Traducir' }).getByRole('button', { name: 'Traducir', exact: true }).click();
  await expect(page.locator('.sheet h1, .sheet h2').first()).toHaveText('EN La partida');
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: /Descargar audio/ }).click();
  const d = page.getByRole('dialog', { name: 'Descargar audio' });
  await d.getByRole('radio', { name: 'Todo' }).click();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await d.getByRole('button', { name: 'Cerrar' }).click();
  // A heading and six paragraphs in each chapter, and the notes of the end with their heading.
  expect(await savedOf(page)).toMatchObject({ done: true, total: 4 * 7 + 9 });
  await add(page, 'viaje.epub', file);
  await expect(page.getByText('Ahora tiene sus notas a pie de página (8)')).toBeVisible();
  // They are translated and then said, each one after its announcement, without being asked for. Those of the end no longer are.
  await expect.poll(() => savedOf(page), { timeout: 15000 }).toMatchObject({ done: true, total: 4 * 7 + 4 * 2 });
});

test('quitarlas mientras suena una no salta lo que queda del párrafo', async ({ page }) => {
  await start(page, { seconds: 30 });
  const z = '<p>El aedo<sup><a href="#n1">1</a></sup> cantaba en el palacio de Alcínoo, rey de los feacios. Todos callaban para escucharlo hasta que terminaba la noche.</p><p>Después se hizo el silencio en toda la sala.</p>';
  await add(page, 'canto.epub', await small(`<h1>El canto</h1>${z}<h2>Notas</h2><ol><li id="n1">Era un cantor de la Grecia antigua, que se acompañaba de una lira.</li></ol>`));
  await page.goto('./#/settings/reading');
  await page.getByLabel('Cuándo').selectOption({ label: 'Al acabar la frase' });
  await page.goBack();
  await page.locator('.sheet .foot .s').first().click();
  await expect(page.locator('.sheet .foot .s.on')).toHaveCount(1);
  await choose(page, 'No leer');
  await expect(page.locator('.sheet > p .s.on')).toContainText('Todos callaban');
});

test('una bibliografía de miles de entradas se pasa de largo', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const f = await start(page);
  const refs = Array.from({ length: 1000 }, (_, i) => `${i + 1}. Autor, A. Un título cualquiera. 2001.`).join('\n\n');
  await add(page, 'ensayo.md', Buffer.from(`# Ensayo\n\nEl texto termina en esta frase.\n\n## Referencias\n\n${refs}\n\n## Apéndice\n\nY aquí sigue el apéndice del ensayo.\n`));
  await play(page);
  await expect.poll(() => f.spoken.some((x) => x.text.includes('sigue el apéndice')), { timeout: 20000 }).toBe(true);
  expect(f.spoken.some((x) => x.text.includes('cualquiera'))).toBe(false);
  expect(errors).toEqual([]);
});

test('un libro de antes las recupera al volver a añadir su archivo, sin repetirse ni perder el sitio', async ({ page }) => {
  await start(page);
  await add(page, 'viaje.epub', await book());
  await older(page);
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await expect(page.locator('.sheet .foot')).toHaveCount(0);
  await tap(page.locator('.sheet > p', { hasText: 'jornada 9 ' }).locator('.s').first(), () => expect(page.locator('.s.on')).toContainText('jornada 9 ', { timeout: 1000 }));
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Notas a pie de página' }).click();
  await expect(page.getByText('Vuelve a añadir el mismo archivo')).toBeVisible();
  const at = await page.locator('.s.on').textContent();
  await add(page, 'otro nombre.epub', await book());
  await expect(page.getByText('Ahora tiene sus notas a pie de página (8)')).toBeVisible();
  await expect(page.locator('.sheet .foot')).toHaveCount(1);
  await expect(page.locator('.s.on')).toHaveText(at!);
  await page.goto('./');
  await expect(page.getByRole('link', { name: /El viaje/ }).or(page.locator('.book', { hasText: 'El viaje' })).first()).toBeVisible();
  const docs = await page.evaluate(() => new Promise<number>((ok) => { const r = indexedDB.open('aedo'); r.onsuccess = () => { const q = r.result.transaction('docs').objectStore('docs').count(); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; }));
  expect(docs).toBe(1);
});

test('las de un PDF se recuperan solas, y se iluminan en la página original', async ({ page }) => {
  await start(page);
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? (process.env.CI ? undefined : 'chrome') });
  const maker = await browser.newPage();
  await maker.setContent(`<html lang="es"><title>El faro</title><style>@page{size:A4;margin:0}body{margin:0;font:12pt/1.4 serif}.h{height:296mm;position:relative;break-after:page;box-sizing:border-box;padding:22mm}sup{font-size:7pt;line-height:0}.n{position:absolute;bottom:24mm;left:22mm;right:22mm;font-size:9pt}</style>
    ${[1, 2].map((n) => `<div class="h"><p>El farero número ${n} subía cada noche la escalera<sup>${n}</sup> con una lámpara encendida en la mano, y contaba los peldaños en voz baja para no perderse.</p><p>Después se quedaba mirando el mar hasta que salía el sol por detrás de las montañas de la isla.</p><div class="n"><sup>${n}</sup> Tenía doscientos peldaños de piedra, según el plano ${n} que se conserva en el ayuntamiento.</div></div>`).join('')}</html>`);
  const pdf = await maker.pdf({ preferCSSPageSize: true });
  await browser.close();
  await add(page, 'faro.pdf', pdf);
  await choose(page, 'Misma voz con aviso');
  await expect(page.locator('.sheet .foot')).toHaveCount(2);
  await older(page);
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await expect(page.locator('.sheet .foot')).toHaveCount(0);
  await expect(page.locator('.sheet .foot').first()).toContainText('Tenía doscientos peldaños de piedra, según el plano 1', { timeout: 20000 });
  const sentence = page.locator('.foot .s', { hasText: 'Tenía' }).first();
  await sentence.click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.getByRole('button', { name: 'Página original' }).click();
  const on = page.locator('.pg .on').first();
  await expect(on).toBeVisible();
  const [a, b] = [await on.boundingBox(), await page.locator('.pg').first().boundingBox()];
  expect((a!.y - b!.y) / b!.height).toBeGreaterThan(0.7);
});

test('las de Word y las de LibreOffice', async ({ page }) => {
  await start(page);
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>');
  z.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>');
  z.file('word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t>La reunión del lunes</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:t xml:space="preserve"> duró tres horas y nadie tomó apuntes de lo que se dijo.</w:t></w:r></w:p></w:body></w:document>`);
  z.file('word/footnotes.xml', `<w:footnotes ${W}><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> Fue en la sala grande.</w:t></w:r></w:p></w:footnote></w:footnotes>`);
  const o = new JSZip();
  o.file('content.xml', '<o:document-content xmlns:o="o" xmlns:text="t"><o:body><o:text><text:p>La reunión del martes<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Fue en el <text:span>patio</text:span>.</text:p></text:note-body></text:note> duró una hora y todos se fueron contentos.</text:p></o:text></o:body></o:document-content>');
  for (const [name, zip, text, note] of [['acta.docx', z, 'La reunión del lunes duró', 'Fue en la sala grande.'], ['acta.odt', o, 'La reunión del martes duró', 'Fue en el patio.']] as const) {
    await add(page, name, await zip.generateAsync({ type: 'nodebuffer' }));
    await choose(page, 'Misma voz con aviso');
    await expect(page.locator('.sheet > p').first()).toContainText(text);
    await expect(page.locator('.sheet .foot')).toContainText(note);
  }
});

test('los ajustes dicen cómo se leen en todos', async ({ page }) => {
  await start(page);
  await add(page, 'viaje.epub', await book());
  await page.goto('./#/settings/reading');
  await page.getByLabel('En los libros').selectOption({ label: 'No leer' });
  await page.goBack();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await expect(page.locator('.sheet .foot')).toHaveCount(0);
  await page.goto('./#/settings/reading');
  await page.getByLabel('En los libros').selectOption({ label: 'Misma voz con aviso' });
  await page.getByRole('switch', { name: /solo son citas/ }).click();
  await page.goBack();
  await expect(page.locator('.sheet .foot')).toHaveCount(2);
});
