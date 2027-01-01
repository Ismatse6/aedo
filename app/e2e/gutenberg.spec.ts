import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked } from './fake';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(() => expect(errors).toEqual([]));

const entry = (id: string, title: string, author: string) => `<entry><id>https://www.gutenberg.org/ebooks/${id}.opds</id><title>${title}</title><content type="text">${author}</content></entry>`;
const feed = (inside: string) => `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Books</title>${inside}</feed>`;
const epub = async () => {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  z.file('c.opf', '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>La Regenta</dc:title><dc:creator>Leopoldo Alas</dc:creator><dc:language>es</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>');
  z.file('a.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><header class="pg-boilerplate pgheader" id="pg-header"><p>The Project Gutenberg eBook of La Regenta</p></header><h1>Capítulo primero</h1><p>La heroica ciudad dormía la siesta. El viento sur, caliente y perezoso, empujaba las nubes blanquecinas que se rasgaban al correr hacia el norte.</p></body></html>');
  return z.generateAsync({ type: 'base64' });
};
/** What is asked of the catalogue. */
async function catalogue(page: Page) {
  const asked: string[] = [];
  const o = { asked, down: false };
  await page.route('https://www.gutenberg.org/**', (r) => {
    const u = new URL(r.request().url());
    asked.push(u.pathname + decodeURIComponent(u.search).replace(/\+/g, ' '));
    const xml = (body: string) => r.fulfill({ contentType: 'application/atom+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: feed(body) });
    if (o.down) return r.abort();
    if (u.pathname === '/ebooks/17073.opds') return xml('<entry><title>La Regenta</title><link type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="https://www.gutenberg.org/ebooks/17073.epub.noimages"/><link type="application/epub+zip" rel="http://opds-spec.org/acquisition" href="https://www.gutenberg.org/ebooks/17073.epub3.images"/></entry>');
    if (u.pathname === '/ebooks/9.opds') return xml('<entry><title>Cuentos morales</title><link type="application/epub+zip" length="90000000" href="https://www.gutenberg.org/ebooks/9.epub3.images"/><link type="application/epub+zip" length="500000" href="https://www.gutenberg.org/ebooks/9.epub.noimages"/></entry>');
    if (u.pathname === '/ebooks/5.opds') return xml('<entry><title>Una grabación</title></entry>');
    if (u.searchParams.get('query')?.startsWith('nada')) return xml('');
    if (u.searchParams.has('start_index')) return xml(entry('9', 'Cuentos morales (Spanish)', 'Leopoldo Alas'));
    return xml(`<link rel="next" href="/x"/><entry><id>https://www.gutenberg.org/ebooks/author/7120.opds</id><title>Alas, Leopoldo</title></entry>${entry('17073', 'La Regenta (Spanish)', 'Leopoldo Alas')}${entry('5', 'Una grabación (Spanish)', 'Nadie')}`);
  });
  return o;
}
const begin = async (page: Page) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: /Buscar libros gratis/ }).click();
  return page.getByRole('dialog', { name: 'Buscar libros gratis' });
};

test('un libro de Project Gutenberg se busca y se añade sin su licencia', async ({ page }) => {
  const { links } = await fakeServer(page, { file: { url: 'https://www.gutenberg.org/cache/epub/17073/x.epub', file: await epub(), name: 'x.epub', mime: 'application/epub+zip' } });
  await linked(page);
  const o = await catalogue(page);
  const d = await begin(page);
  await expect(d.getByText('se envía a Project Gutenberg')).toBeVisible();
  await d.getByRole('searchbox').fill('alas');
  // Nothing goes out while one writes.
  expect(o.asked).toEqual([]);
  await d.getByRole('searchbox').press('Enter');
  const book = d.getByRole('button', { name: 'La Regenta Leopoldo Alas' });
  await expect(book).toBeVisible();
  await expect(d.getByText('Alas, Leopoldo')).toHaveCount(0);
  await d.getByRole('button', { name: 'Ver más' }).click();
  await expect(d.getByRole('button', { name: /Cuentos morales/ })).toBeVisible();
  await expect(d.getByRole('button', { name: 'Ver más' })).toHaveCount(0);
  expect(o.asked).toEqual(['/ebooks/search.opds/?query=alas l.es', '/ebooks/search.opds/?query=alas l.es&start_index=26']);
  // One without a text says so, and the others are still there.
  await d.getByRole('button', { name: /Una grabación/ }).click();
  await expect(d.getByRole('alert')).toHaveText('Ese libro no está en EPUB. Prueba con otro.');
  await book.click();
  await expect(page.locator('.sheet')).toContainText('La heroica ciudad');
  await expect(page.locator('.sheet')).not.toContainText('Project Gutenberg');
  expect(links).toEqual(['https://www.gutenberg.org/ebooks/17073.epub3.images']);
  // It is known that it is already here.
  const again = await begin(page);
  await again.getByRole('searchbox').fill('alas');
  await again.getByRole('searchbox').press('Enter');
  await again.getByRole('button', { name: /La Regenta.*Ya lo tienes/ }).click();
  await expect(page.locator('.sheet')).toContainText('La heroica ciudad');
  expect(links).toHaveLength(1);
});

test('uno con demasiadas imágenes viene sin ellas, y el catálogo no le cambia el título', async ({ page }) => {
  const { links } = await fakeServer(page, { file: { url: 'https://www.gutenberg.org/ebooks/9.epub.noimages', file: await epub(), name: 'x', mime: 'application/epub+zip' } });
  await linked(page);
  await catalogue(page);
  const d = await begin(page);
  await d.getByRole('searchbox').fill('alas');
  await d.getByRole('searchbox').press('Enter');
  await d.getByRole('button', { name: 'Ver más' }).click();
  await d.getByRole('button', { name: /Cuentos morales/ }).click();
  await expect(page.locator('.sheet')).toContainText('La heroica ciudad');
  expect(links).toEqual(['https://www.gutenberg.org/ebooks/9.epub.noimages']);
  const docs = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('aedo'); r.onsuccess = () => ok(r.result); });
    const all = db.transaction('docs').objectStore('docs').getAll();
    await new Promise((ok) => { all.onsuccess = ok; });
    db.close();
    return all.result as { title: string; named?: boolean }[];
  });
  // The title is the one of the book itself, and not a guess from the name of a file.
  expect(docs.map((x) => [x.title, !!x.named])).toEqual([['La Regenta', false]]);
});

test('sin resultados o sin respuesta se dice, y sin servidor se explica', async ({ page, browser }, info) => {
  await fakeServer(page);
  await linked(page);
  const o = await catalogue(page);
  const d = await begin(page);
  await d.getByRole('combobox').selectOption('');
  await d.getByRole('searchbox').fill('nada');
  await d.getByRole('button', { name: 'Buscar' }).click();
  await expect(d.getByText('No hay ningún libro así.')).toBeVisible();
  expect(o.asked).toEqual(['/ebooks/search.opds/?query=nada']);
  o.down = true;
  await d.getByRole('button', { name: 'Buscar' }).click();
  await expect(d.getByRole('alert')).toHaveText('Project Gutenberg no responde. Inténtalo más tarde.');
  const alone = await (await browser.newContext(info.project.use as object)).newPage();
  await alone.addInitScript(() => localStorage.setItem('aedo.settings', JSON.stringify({ uiLang: 'es', onboarded: true, catalog: false })));
  await expect((await begin(alone)).getByText('los trae tu servidor Aedo')).toBeVisible();
});
