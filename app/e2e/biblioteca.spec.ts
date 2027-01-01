import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';

/** Un EPUB mínimo, con su ficha. */
async function epub(title: string, author: string, extra = '', lang = 'es'): Promise<Buffer> {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  z.file('c.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>${lang}</dc:language>${extra}</metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`);
  z.file('a.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><h1>Capítulo 1</h1>${'<p>Era una noche tranquila y el viento soplaba entre los árboles de la casa.</p>'.repeat(20)}</body></html>`);
  return z.generateAsync({ type: 'nodebuffer' });
}
const BOOKS: [string, string, string][] = [
  ['Dune', 'Frank Herbert', '<dc:date>1965</dc:date><dc:subject>Science fiction</dc:subject>'],
  ['Solaris', 'Stanisław Lem', '<dc:date>1961</dc:date><dc:subject>Science fiction</dc:subject>'],
  ['Rayuela', 'Julio Cortázar', '<dc:date>1963</dc:date><dc:subject>Novela</dc:subject><dc:publisher>Sudamericana</dc:publisher>'],
  ['Bestiario', 'Julio Cortázar', '<dc:date>1951</dc:date><dc:subject>Cuentos</dc:subject>'],
];
const load = async (page: Page, list = BOOKS) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles(await Promise.all(list.map(async ([t, a, x]) => ({ name: `${t}.epub`, mimeType: 'application/epub+zip', buffer: await epub(t, a, x) }))));
  if (list.length > 1) await expect(page.locator('.doc')).toHaveCount(list.length);
};
const titles = (page: Page) => page.locator('.doc h2').allTextContents();
const filters = (page: Page) => page.getByRole('button', { name: /^Filtros/ });

test('filtra por género, década y autor, y recuerda el filtro al volver de un libro', async ({ page }) => {
  await load(page);
  await filters(page).click();
  const sheet = page.locator('dialog');
  await sheet.getByRole('button', { name: /^Ciencia ficción/ }).click();
  await expect(sheet.getByRole('button', { name: 'Ver 2' })).toBeVisible();
  await sheet.getByRole('button', { name: /^Novela\s*1/ }).click();
  await sheet.getByRole('button', { name: /^Años 1960/ }).click();
  await sheet.getByRole('button', { name: 'Ver 3' }).click();
  expect((await titles(page)).sort()).toEqual(['Dune', 'Rayuela', 'Solaris']);
  await page.locator('.doc a').first().click();
  await page.getByRole('button', { name: 'Volver' }).click();
  await expect(page.locator('.doc')).toHaveCount(3);
  await page.locator('.quick').getByRole('button', { name: 'Años 1960' }).click();
  await page.locator('.quick').getByRole('button', { name: 'Ciencia ficción' }).click();
  expect(await titles(page)).toEqual(['Rayuela']);
});

test('años a mano y orden por autor con sus títulos', async ({ page }) => {
  await load(page);
  await filters(page).click();
  await page.getByLabel('Desde').fill('1950');
  await page.getByLabel('Hasta').fill('1961');
  await page.locator('dialog').getByRole('button', { name: 'Ver 2' }).click();
  expect((await titles(page)).sort()).toEqual(['Bestiario', 'Solaris']);
  await page.locator('.quick').getByRole('button', { name: '1950–1961' }).click();
  await page.getByRole('button', { name: 'Cómo se ve' }).click();
  await page.getByRole('radiogroup', { name: 'Ordenar por: Mis libros' }).getByRole('radio', { name: 'Autor' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.group h2')).toHaveText(['Julio Cortázar', 'Frank Herbert', 'Stanisław Lem']);
});

test('la biblioteca se pone a gusto de cada uno en la propia biblioteca, y se queda así', async ({ page }) => {
  await load(page);
  await expect(page.locator('.group')).toHaveCount(0);
  const look = page.getByRole('button', { name: 'Cómo se ve' });
  const groups = page.getByRole('radiogroup', { name: 'Agrupar por: Mis libros' });
  await look.click();
  await groups.getByRole('radio', { name: 'Década' }).click();
  await page.getByRole('radiogroup', { name: 'Ordenar por: Mis libros' }).getByRole('radio', { name: 'Título' }).click();
  await page.getByRole('radiogroup', { name: 'Cómo se ven los libros: Mis libros' }).getByRole('radio', { name: 'Lista' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.grid.list .group h2')).toHaveText(['Años 1960', 'Años 1950']);
  expect(await titles(page)).toEqual(['Dune', 'Rayuela', 'Solaris', 'Bestiario']);
  await page.reload();
  await expect(page.locator('.grid.list .group h2')).toHaveText(['Años 1960', 'Años 1950']);
  // The filters go on doing their part.
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('cortázar');
  await expect(page.locator('.doc h2')).toHaveText(['Rayuela', 'Bestiario']);
  // On a list everything can still be touched.
  await page.locator('.doc').first().getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem', { name: 'Detalles' })).toBeVisible();
  await page.keyboard.press('Escape');

  await look.click();
  await expect(page.getByRole('switch', { name: /Seguir escuchando/ })).toHaveAttribute('aria-checked', 'true');
  await groups.getByRole('radio', { name: 'Autor' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('');
  await expect(page.locator('.group h2')).toHaveText(['Julio Cortázar', 'Frank Herbert', 'Stanisław Lem']);
});

test('la ficha: favorito, etiquetas, editar y otros del mismo año', async ({ page }) => {
  await load(page);
  const card = async (t: string) => {
    await page.locator('.doc', { hasText: t }).getByRole('button', { name: 'Más opciones' }).click();
    await page.getByRole('menuitem', { name: 'Detalles' }).click();
  };
  await card('Dune');
  const sheet = page.locator('dialog');
  await sheet.getByRole('button', { name: 'Añadir a favoritos' }).click();
  await sheet.getByLabel('Nueva etiqueta').fill('desierto');
  await sheet.getByLabel('Nueva etiqueta').press('Enter');
  await expect(sheet.getByRole('button', { name: 'desierto' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Editar' }).click();
  await sheet.getByLabel('Año').fill('1963');
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  await sheet.getByRole('button', { name: '1963', exact: true }).click();
  await expect(page.locator('.doc')).toHaveCount(2);
  expect((await titles(page)).sort()).toEqual(['Dune', 'Rayuela']);
  await page.reload();
  await page.getByRole('button', { name: 'Favoritos' }).click();
  expect(await titles(page)).toEqual(['Dune']);
  await page.getByRole('button', { name: 'Favoritos' }).click();
  await page.getByRole('searchbox', { name: 'Buscar' }).fill('desierto');
  expect(await titles(page)).toEqual(['Dune']);
});

test.describe('con el catálogo', () => {
  test.use({ storageState: { cookies: [], origins: [{ origin: 'http://127.0.0.1:5274', localStorage: [{ name: 'aedo.settings', value: '{"uiLang":"es"}' }] }] } });
  test('completa los libros, sugiere otros y no pregunta por lo que no es un libro', async ({ page }) => {
    const asked: string[] = [];
    await page.route('https://covers.openlibrary.org/**', (r) => r.abort());
    await page.route('https://openlibrary.org/**', (r) => {
      const q = new URL(r.request().url()).searchParams.get('q')!;
      asked.push(q);
      const docs = q.startsWith('subject:')
        ? [{ key: '/works/U', title: 'Ubik', author_name: ['Philip K. Dick'], first_publish_year: 1969, subject: ['Science fiction'], edition_count: 90, editions: { docs: [{ title: 'Ubik', language: ['spa'] }] } },
           { key: '/works/M', title: 'The Time Machine', author_name: ['H. G. Wells'], first_publish_year: 1895, subject: ['Science fiction'], editions: { docs: [{ title: 'La máquina del tiempo/The Time  Machine', language: ['spa'] }] } },
           { key: '/works/N', title: 'Neuromancer', author_name: ['William Gibson'], first_publish_year: 1984, subject: ['Science fiction'], editions: { docs: [{ title: 'Neuromancer', language: ['eng'] }] } },
           { key: '/works/D', title: 'Dune', author_name: ['Frank Herbert'], subject: ['Science fiction'], editions: { docs: [{ title: 'Dune', language: ['spa'] }] } }]
        : /dune/i.test(q)
          ? [{ key: '/works/D', title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965, subject: ['Science fiction', 'Fiction'], edition_count: 156 }]
          : [];
      return r.fulfill({ json: { docs }, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    await page.goto('./');
    await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
    await page.locator('input[type=file][accept]').first().setInputFiles([
      { name: 'Frank Herbert - Dune.epub', mimeType: 'application/epub+zip', buffer: await epub('', '', '', 'en') },
      { name: 'Carta privada.txt', mimeType: 'text/plain', buffer: Buffer.from('Querida Ana: te escribo para contarte cómo va todo por aquí.') },
    ]);
    const dune = page.locator('.doc', { hasText: 'Frank Herbert' });
    await expect(dune.locator('h2')).toHaveText('Dune', { timeout: 10000 });
    await expect(page.getByRole('heading', { name: 'Si te gusta «Dune»' })).toBeVisible({ timeout: 12000 });
    await expect(page.locator('.tips:not([aria-busy]) li b')).toHaveText(['Ubik', 'La máquina del tiempo']);
    await page.getByRole('button', { name: 'Sobre «Ubik»' }).click();
    await expect(page.locator('dialog')).toContainText('Philip K. Dick');
    await expect(page.locator('dialog').getByRole('link')).toHaveCount(0);
    await page.locator('dialog').getByRole('button', { name: 'Cerrar' }).click();
    // Un filtro sin libros propios también propone.
    await filters(page).click();
    await page.locator('dialog').getByRole('button', { name: /^Ciencia ficción/ }).click();
    await page.locator('dialog').getByRole('button', { name: /^Años 1970/ }).click();
    await page.locator('dialog').getByRole('button', { name: 'No tienes ninguno así' }).click();
    await expect(page.locator('.tips:not([aria-busy]) li').first()).toContainText('Ubik', { timeout: 10000 });
    // El libro está en inglés, pero la app está en español.
    expect(asked.filter((q) => /^(subject|author):/.test(q)).every((q) => q.endsWith('language:spa'))).toBe(true);
    expect(asked.join('\n')).not.toMatch(/carta|privada|ana/i);
    expect(asked.at(-1)).toContain('first_publish_year:[1970 TO 1979]');
  });
});

test('encuentra los libros de una carpeta y añade los elegidos', async ({ page, isMobile }) => {
  test.skip(isMobile, 'en el móvil la búsqueda la hace la app de Android');
  const dir = mkdtempSync(join(tmpdir(), 'aedo-'));
  mkdirSync(join(dir, 'novelas'));
  for (const [t, a, x] of BOOKS) writeFileSync(join(dir, 'novelas', `${t}.epub`), await epub(t, a, x));
  writeFileSync(join(dir, 'roto.epub'), 'nada');
  writeFileSync(join(dir, 'foto.jpg'), 'nada');
  await load(page, BOOKS.slice(0, 1));
  await expect(page.locator('.sheet')).toBeVisible();
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: /Buscar libros en una carpeta/ }).click();
  await page.locator('input[webkitdirectory]').setInputFiles(dir);
  await expect(page.locator('.cand')).toHaveCount(3);
  await expect(page.getByText('1 ya están en tu biblioteca · 1 no se pueden abrir')).toBeVisible();
  await page.locator('.cand', { hasText: 'Solaris' }).click();
  await page.getByRole('button', { name: 'Añadir 2' }).click();
  await expect(page.locator('.doc')).toHaveCount(3);
  expect((await titles(page)).sort()).toEqual(['Bestiario', 'Dune', 'Rayuela']);
});

/** Un PDF de una página, con texto o sin él. */
function pdf(text: string): Buffer {
  const body = text ? `BT /F1 12 Tf 60 700 Td (${text}) Tj ET` : '0 0 m 100 100 l S';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${body.length}>>stream\n${body}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  return Buffer.from(`%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj${o}endobj`).join('\n')}\ntrailer<</Root 1 0 R>>`);
}

async function chooseFolder(page: Page, files: Record<string, Buffer | string>) {
  const dir = mkdtempSync(join(tmpdir(), 'aedo-'));
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  await page.goto('./#/find');
  await page.locator('input[webkitdirectory]').setInputFiles(dir);
  await expect(page.locator('.cand')).toHaveCount(Object.keys(files).length);
  for (const b of await page.getByRole('button', { name: 'Marcar todos' }).all()) await b.click();
}

test('un escaneado se queda en la biblioteca y dice qué le falta', async ({ page, isMobile }) => {
  test.skip(isMobile, 'en el móvil la búsqueda la hace la app de Android');
  await chooseFolder(page, { 'Atlas viejo.pdf': pdf(''), 'Carta.pdf': pdf('Era una noche tranquila y el viento soplaba entre los arboles de la casa de campo.') });
  await expect(page.locator('.cand', { hasText: 'Atlas viejo' })).toContainText('Escaneado');
  await page.getByRole('button', { name: 'Añadir 2' }).click();
  await expect(page.locator('.doc')).toHaveCount(2);
  await expect(page.locator('.doc.waits')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.doc.waits')).toContainText('Escaneado');
  await page.locator('.doc.waits a').click();
  await expect(page.getByRole('status').first()).toContainText('es un documento escaneado');
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await expect(page.locator('.doc')).toHaveCount(1);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.locator('.doc')).toHaveCount(2);
});

test('lo añadido sigue ahí si la app se cierra a medias, y se termina de leer', async ({ page, isMobile }) => {
  test.skip(isMobile, 'en el móvil la búsqueda la hace la app de Android');
  const files: Record<string, Buffer> = {};
  for (let i = 1; i <= 12; i++) files[`${i}.epub`] = await epub(`Libro ${i}`, 'Ana Ruiz');
  await chooseFolder(page, files);
  await page.getByRole('button', { name: 'Añadir 12' }).click();
  await expect(page.locator('.doc')).toHaveCount(12);
  await page.reload();
  await expect(page.locator('.doc')).toHaveCount(12);
  await expect(page.locator('.doc.waits')).toHaveCount(0);
  await page.locator('.doc', { hasText: 'Libro 7' }).locator('a').click();
  await expect(page.locator('.sheet')).toContainText('noche tranquila');
});

test('un libro que cerró la app dos veces no se vuelve a abrir solo', async ({ page }) => {
  await load(page, BOOKS.slice(0, 2));
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open('aedo'); q.onsuccess = () => r(q.result); });
    const s = db.transaction('docs', 'readwrite').objectStore('docs');
    const all = await new Promise<{ title: string; waiting?: object }[]>((r) => { const q = s.getAll(); q.onsuccess = () => r(q.result); });
    const d = all.find((x) => x.title === 'Dune')!;
    s.put({ ...d, waiting: { tries: 2 } });
    await new Promise((r) => { s.transaction.oncomplete = r; });
    db.close();
  });
  await page.goto('./#/');
  await page.reload();
  await expect(page.locator('.doc', { hasText: 'Dune' })).toContainText('No se puede leer');
  await page.locator('.doc', { hasText: 'Dune' }).locator('a').click();
  await expect(page.getByRole('status').first()).toContainText('demasiado pesado');
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
});

test('cada ajuste está en su apartado, y los atajos solo salen con teclado', async ({ page, isMobile }) => {
  await page.goto('./#/settings');
  const list = page.getByRole('navigation', { name: 'Ajustes' });
  await expect(list.getByRole('link', { name: 'Atajos de teclado' })).toHaveCount(isMobile ? 0 : 1);
  // Without a server there is nothing of it to change.
  await expect(list.getByRole('link', { name: /Motores de voz|Espacio para libros/ })).toHaveCount(0);
  await list.getByRole('link', { name: /Lectura/ }).click();
  await expect(page.getByRole('switch', { name: /Omitir citas|citas/ }).first()).toBeVisible();
  // On a phone each one is a screen, with its way back. With room, the list stays.
  await expect(list).toHaveCount(isMobile ? 0 : 1);
  if (isMobile) await page.getByRole('button', { name: 'Volver' }).click();
  await list.getByRole('link', { name: /Acerca de Aedo/ }).click();
  await expect(page.getByText(/^Aedo \d/)).toBeVisible();
  const [lyre, text] = await Promise.all([page.locator('.view .lyre').last().boundingBox(), page.getByText(/^Aedo \d/).boundingBox()]);
  expect(lyre!.width).toBeCloseTo(44, 0);
  expect(text!.x).toBeGreaterThanOrEqual(lyre!.x + lyre!.width + 10);
});

test('en la lista, el menú de un libro queda por encima de los siguientes', async ({ page }) => {
  await page.goto('./');
  for (const title of ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco']) {
    await page.goto('./#/');
    await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
    await page.getByRole('button', { name: 'Pegar texto' }).click();
    await page.getByPlaceholder('Título (opcional)').fill(title);
    await page.getByRole('textbox', { name: 'Pegar texto' }).fill('Una frase cualquiera para llenar el libro.');
    await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
    await expect(page.locator('.sheet')).toBeVisible();
  }
  for (const layout of ['list', 'small', 'covers']) {
    await page.evaluate((layout) => { const s = JSON.parse(localStorage.getItem('aedo.settings')!); localStorage.setItem('aedo.settings', JSON.stringify({ ...s, library: { ...s.library, layout } })); }, layout);
    await page.goto('./#/');
    await page.reload();
    await page.getByRole('button', { name: 'Más opciones' }).first().click();
    await page.locator('.menu').evaluate((m) => Promise.all(m.getAnimations().map((x) => x.finished)));
    // Whatever is touched on the menu is the menu.
    const covered = await page.locator('.menu').evaluate((m) => {
      const r = m.getBoundingClientRect();
      const out: string[] = [];
      for (let x = r.left + 8; x < r.right - 8; x += 12) for (let y = r.top + 8; y < r.bottom - 8; y += 6) {
        const e = document.elementFromPoint(x, y);
        if (!m.contains(e)) out.push(`${e?.tagName}.${e?.className}`);
      }
      return [...new Set(out)];
    });
    expect(covered).toEqual([]);
  }
});
