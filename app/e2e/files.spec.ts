import { readFile } from 'node:fs/promises';
import { chromium, expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked } from './fake';

// The page only lets its own files run: nothing that opens a document may need more.
let blocked: string[] = [];
test.beforeEach(({ page }) => {
  blocked = [];
  page.on('console', (m) => m.text().includes('Content Security Policy') && blocked.push(m.text()));
});
test.afterEach(() => expect(blocked).toEqual([]));

const open = async (page: Page, name: string, buffer: Buffer) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /archivo/i }).first().click()]);
  await fc.setFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('.sheet')).toBeVisible();
};

const epub = (nav: [string, string][], files: Record<string, string>) => {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="o/c.opf"/></rootfiles></container>');
  z.file('o/c.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Libro</dc:title><dc:language>es</dc:language></metadata><manifest><item id="n" href="t.ncx" media-type="application/x-dtbncx+xml"/>${Object.keys(files).map((f) => `<item id="${f}" href="${f}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${Object.keys(files).map((f) => `<itemref idref="${f}"/>`).join('')}</spine></package>`);
  const points = nav.map(([t, src]) => `<navPoint><navLabel><text>${t}</text></navLabel><content src="${src}"/></navPoint>`).join('');
  z.file('o/t.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${points}</navMap></ncx>`);
  for (const [f, body] of Object.entries(files)) z.file(`o/${f}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title/></head><body>${body}</body></html>`);
  return z.generateAsync({ type: 'nodebuffer' });
};

test('EPUB: la portada va encima del primer capítulo, y no sola en una pantalla', async ({ page }) => {
  const long = 'Este capítulo tiene bastante que contar. '.repeat(12);
  await open(page, 'libro.epub', await epub([['La Odisea', 'a.xhtml'], ['Canto primero', 'b.xhtml'], ['Canto segundo', 'c.xhtml']], { a: '<h1>La Odisea</h1><p>Homero</p>', b: `<h2>Canto primero</h2><p>${long}</p>`, c: `<h2>Canto segundo</h2><p>${long}</p>` }));
  await expect(page.locator('.sheet')).toHaveText(/^La Odisea\s*Homero\s*Canto primero\s*Este/);
  if (!(await page.locator('.toc').isVisible())) await page.getByRole('button', { name: 'Índice' }).click();
  await expect(page.locator('.toc button')).toHaveCount(2);
});

test('EPUB: separa los capítulos que comparten archivo', async ({ page }) => {
  await open(page, 'libro.epub', await epub([['Uno', 'a.xhtml#u'], ['Dos', 'a.xhtml#d'], ['Tres', 'b.xhtml#t']], {
    a: '<p>Portada</p><h2><a id="u"></a>Uno</h2><p>Primero.</p><a id="d"/><h2>Dos</h2><p>Segundo.</p>',
    b: '<p>Sigue el dos.</p><h2 id="t">Tres</h2><p>Tercero.</p>',
  }));
  await expect(page.locator('.sheet')).toHaveText(/^Portada/);
  // On a wide screen the contents stay open after choosing; on a phone they close.
  const contents = async (open: boolean) => {
    if ((await page.locator('.toc').isVisible()) !== open) await page.getByRole('button', { name: 'Índice' }).click();
  };
  await contents(true);
  await page.locator('.toc').getByRole('button', { name: /^Dos/ }).click();
  await expect(page.locator('.sheet')).toHaveText(/^Dos/);
  await contents(true);
  await page.locator('.toc').getByRole('button', { name: /^Inicio/ }).click();
  await expect(page.locator('.sheet')).toHaveText(/^Portada/);
  await contents(false);
  const next = page.getByRole('navigation', { name: 'Índice' }).getByRole('button').last();
  for (const text of [/^Uno\s*Primero\./, /^Dos\s*Segundo\.\s*Sigue el dos\./, /^Tres\s*Tercero\./]) {
    await next.click();
    await expect(page.locator('.sheet')).toHaveText(text);
  }
});

test('PDF: extrae el texto en orden y muestra la hoja original', async ({ page }) => {
  const pdf = await makePdf(`<html lang="es"><title>Informe del faro</title><style>body{font:12pt serif}.c{columns:2;column-gap:30px}h1{font-size:26pt}</style>
    <h1>Informe del faro</h1><div class="c">${Array.from({ length: 14 }, (_, i) => `<p>Párrafo número ${i + 1}, que ocupa varias líneas para comprobar que las columnas se leen en su orden y no mezcladas.</p>`).join('')}</div></html>`);
  await open(page, 'faro.pdf', pdf);
  await expect(page.locator('.sheet h2')).toHaveText('Informe del faro');
  const text = ((await page.locator('.sheet').textContent()) ?? '').replace(/\s+/g, ' ');
  const order = [...text.matchAll(/Párrafo número (\d+)/g)].map((m) => Number(m[1]));
  expect(order).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
  await page.getByRole('button', { name: /original/i }).first().click();
  const canvas = page.locator('.pg canvas').first();
  await expect(canvas).toBeVisible();
  // Al girar el móvil se vuelve a dibujar, para que no quede borrosa.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width + 300, height: size.height });
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.width / c.getBoundingClientRect().width / Math.min(devicePixelRatio, 2.5))).toBeGreaterThan(0.99);
});

/** Only Chrome prints to PDF, also when another browser is being tested. */
async function makePdf(html: string) {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? (process.env.CI ? undefined : 'chrome') });
  const maker = await browser.newPage();
  await maker.setContent(html);
  const pdf = await maker.pdf({ format: 'A4' });
  await browser.close();
  return pdf;
}

/** A PDF whose pages hold no text at all. */
const blankPdf = (pages: number) => makePdf('<div style="height:90vh;background:#eee;break-after:page"></div>'.repeat(pages));

const choose = async (page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /archivo/i }).first().click()]);
  await fc.setFiles(files);
};

test('PDF escaneado: el servidor reconoce el texto, y lo instala la primera vez', async ({ page }) => {
  const f = await fakeServer(page, {
    reader: 'available',
    pages: [
      ['El faro llevaba apagado muchos años cuando llegó la nueva farera con', 'su maleta, y nadie en la isla recordaba ya quién lo había encendido la'],
      ['última vez. Aquella noche volvió la luz.'],
    ],
  });
  await linked(page);
  await page.goto('./');
  await expect(page.getByText('Conectado').first()).toBeAttached();
  await choose(page, [{ name: 'faro.pdf', mimeType: 'application/pdf', buffer: await blankPdf(2) }]);
  await expect(page.getByText(/Instalando el lector/)).toBeVisible();
  // The sentence that crosses the page is read in one go.
  await expect(page.locator('.sheet')).toContainText('lo había encendido la última vez. Aquella noche volvió la luz.');
  expect(f.pages).toHaveLength(0);
});

test('fotos de varias páginas: un solo documento', async ({ page }) => {
  await fakeServer(page, { reader: 'installed', pages: [['Querida Ana:'], ['Te escribo desde la isla, donde no hay cobertura.']] });
  await linked(page);
  const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  await choose(page, [1, 2].map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer })));
  await expect(page.locator('.sheet')).toContainText('Querida Ana:');
  await expect(page.locator('.sheet')).toContainText('Te escribo desde la isla');
});

test('sin servidor, explica qué hace falta para un escaneado', async ({ page }) => {
  await choose(page, [{ name: 'faro.pdf', mimeType: 'application/pdf', buffer: await blankPdf(1) }]);
  await expect(page.getByText(/es un documento escaneado/)).toBeVisible();
});

test('lee un documento de LibreOffice y una presentación', async ({ page }) => {
  await open(page, 'informe.odt', await readFile('e2e/docs/informe.odt'));
  await expect(page.locator('.sheet')).toContainText('Informe de la costa');
  await page.goto('/#/');
  await open(page, 'clase.pptx', await readFile('e2e/docs/clase.pptx'));
  await expect(page.locator('.sheet')).toContainText('Clase de literatura griega');
  const docs = await page.evaluate(
    () =>
      new Promise<{ title: string; author?: string; chapters: string[][] }[]>((done) => {
        const o = indexedDB.open('aedo');
        o.onsuccess = () => {
          const t = o.result.transaction(['docs', 'content']);
          const [d, c] = [t.objectStore('docs').getAll(), t.objectStore('content').getAll()];
          t.oncomplete = () =>
            done(d.result.map((x) => ({ title: x.title, author: x.author, chapters: c.result.find((y) => y.id === x.id).chapters.map((ch: { title: string; blocks: { type: string; text: string }[] }) => [ch.title, ...ch.blocks.map((b) => `${b.type} ${b.text}`)]) })));
        };
      }),
  );
  const odt = docs.find((d) => d.title === 'Informe de la costa')!;
  expect(odt.author).toBe('Autora de prueba');
  expect(odt.chapters.map((c) => c[0])).toEqual(['Informe de la costa', 'Primera parte', 'Segunda parte']);
  expect(odt.chapters[1]).toEqual(expect.arrayContaining(['li Pan', 'p Marzo · 12']));
  expect(odt.chapters[2]).toContain('p Vino del mar el viento,\ntrajo noticias de lejos,');
  const slides = docs.find((d) => d.title === 'La voz de los aedos')!;
  expect(slides.chapters.map((c) => c[0])).toEqual(['La voz de los aedos', 'Quiénes eran', 'Un cuadro', 'Una diapositiva sin título, solo con un texto…']);
  expect(slides.chapters[1]).toContain('li Se acompañaban de una cítara & una voz <clara>.');
  expect(slides.chapters[2]).toContain('p Demódoco · Odisea');
  expect(JSON.stringify(slides)).not.toContain('Notas del orador');
});
