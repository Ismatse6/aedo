import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { tap } from './fake';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(() => expect(errors).toEqual([]));

const start = async (page: Page) => {
  await page.addInitScript(() => localStorage.getItem('aedo.settings') ?? localStorage.setItem('aedo.settings', JSON.stringify({ uiLang: 'es', onboarded: true, catalog: false })));
  await page.goto('./#/');
};
const add = async (page: Page, title: string, text: string) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(text);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
const story = (who: string) => Array.from({ length: 40 }, (_, i) => `${who} salió al camino el día ${i + 1} y no volvió hasta la noche.`).join('\n\n');
const bring = async (page: Page, file: { name: string; buffer: Buffer }) => {
  await page.goto('./#/settings/storage');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Recuperar una copia' }).click()]);
  await fc.setFiles({ ...file, mimeType: 'application/zip' });
};

test('la biblioteca se guarda en un archivo y vuelve en otro dispositivo', async ({ page, browser }, info) => {
  await start(page);
  await page.goto('./#/settings/storage');
  await expect(page.getByRole('button', { name: 'Guardar una copia' })).toBeDisabled();
  await add(page, 'La Odisea', story('Ulises'));
  await tap(page, 11);
  await page.getByRole('button', { name: 'Pausar' }).click().catch(() => {});
  await page.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
  await page.getByPlaceholder('Lo que quieras recordar').fill('Para el club');
  await page.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await add(page, 'La Ilíada', story('Aquiles'));
  await page.goto('./#/settings/storage');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Guardar una copia' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^Aedo \d{4}-\d\d-\d\d\.zip$/);
  await expect(page.getByText('Copia guardada en tus descargas')).toBeVisible();
  const copy = { name: 'Aedo.zip', buffer: await readFile(await file.path()) };

  const context = await browser.newContext(info.project.use as object);
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await start(other);
  await bring(other, copy);
  const ask = other.getByRole('dialog', { name: '¿Recuperar esta copia?' });
  await expect(ask).toContainText('Libros: 2. Notas: 1.');
  await expect(ask.getByRole('switch', { name: /ajustes/ })).toHaveAttribute('aria-checked', 'true');
  await ask.getByRole('button', { name: 'Recuperar' }).click();
  await expect(other.getByText('Copia recuperada. Libros nuevos: 2. Notas: 1.')).toBeVisible();
  // Again: nothing is repeated, and now its own settings are left alone.
  await bring(other, copy);
  await expect(ask.getByRole('switch', { name: /ajustes/ })).toHaveAttribute('aria-checked', 'false');
  await ask.getByRole('button', { name: 'Recuperar' }).click();
  await expect(other.getByText('Copia recuperada. Libros nuevos: 0. Notas: 0.')).toBeVisible();
  await other.goto('./#/');
  await other.reload();
  await expect(other.getByRole('link', { name: /La Ilíada/ }).first()).toBeVisible();
  await other.getByRole('link', { name: /La Odisea/ }).first().click();
  await expect(other.locator('.s.on')).toContainText('día 12 ');
  await other.locator('.pin').first().click();
  await expect(other.getByPlaceholder('Lo que quieras recordar')).toHaveValue('Para el club');
  await context.close();
});

test('un archivo que no es una copia se dice, y no cambia nada', async ({ page }) => {
  await start(page);
  await bring(page, { name: 'otro.zip', buffer: Buffer.from('no soy una copia') });
  await expect(page.getByText('Este archivo no es una copia de Aedo, o está dañado.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('con el libro abierto va al punto de la copia, y deja volver', async ({ page }) => {
  await start(page);
  await add(page, 'La Odisea', story('Ulises'));
  const go = async (n: number) => {
    await tap(page, n);
    await page.getByRole('button', { name: 'Pausar' }).click().catch(() => {});
  };
  await go(20);
  await page.goto('./#/settings/storage');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Guardar una copia' }).click()]);
  const copy = { name: 'Aedo.zip', buffer: await readFile(await file.path()) };
  // As in a device where it was only begun, before that.
  await page.goto('./#/');
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('aedo'); r.onsuccess = () => ok(r.result); });
    const docs = db.transaction('docs', 'readwrite').objectStore('docs');
    const all = docs.getAll();
    await new Promise<void>((ok) => { all.onsuccess = () => { for (const d of all.result) docs.put({ ...d, stop: { chapter: 0, block: 1, from: 0, at: 5 }, position: { chapter: 0, segment: 1 }, progress: 0.02 }); ok(); }; });
    db.close();
  });
  await page.reload();
  await page.getByRole('link', { name: /La Odisea/ }).first().click();
  await expect(page.locator('.s.on')).toContainText('día 2 ');
  await bring(page, copy);
  await page.getByRole('dialog', { name: '¿Recuperar esta copia?' }).getByRole('button', { name: 'Recuperar' }).click();
  await expect(page.getByText('Copia recuperada. Libros nuevos: 0. Notas: 0.')).toBeVisible();
  await page.goto('./#/');
  await page.getByRole('link', { name: /La Odisea/ }).first().click();
  await expect(page.locator('.s.on')).toContainText('día 21 ');
});
