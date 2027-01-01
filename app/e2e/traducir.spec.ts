import { expect, test, type Page } from '@playwright/test';
import { fakeServer, linked, type Fake } from './fake';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  errors.set(page, list);
  page.on('pageerror', (e) => list.push(String(e)));
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

const start = async (page: Page, o: Partial<Fake> = {}) => {
  const f = await fakeServer(page, { seconds: 5, turns: ['en', 'es', 'fr', 'eu'], turned: 100, ...o });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Probar con un texto de ejemplo' }).click();
  await expect(page.locator('.sheet h2').first()).toHaveText('El aedo ciego');
  return f;
};
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Traducir' });
const translate = async (page: Page, to?: string) => {
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  if (to) await sheet(page).getByRole('combobox').selectOption(to);
  await sheet(page).getByRole('button', { name: 'Traducir', exact: true }).click();
};
// Paragraphs get their real height as they come into sight, and a tap in that same instant may miss.
const tapLast = async (page: Page) => {
  const last = page.locator('.sheet .s').last();
  await expect(async () => {
    await last.click();
    await expect(last).toHaveClass(/\bon\b/, { timeout: 800 });
  }).toPass({ timeout: 8000 });
};
const heading = (page: Page) => page.locator('.sheet h2').first();

test('traduce el libro, lo lee con una voz de ese idioma y vuelve al original', async ({ page }) => {
  const f = await start(page);
  await page.locator('.s', { hasText: 'Colgó la lira' }).click();
  await expect(page.locator('.s.on')).toContainText('Colgó la lira');
  await page.getByRole('button', { name: 'Pausar' }).click();
  await translate(page);
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  await expect(page.locator('.s.raw')).toHaveCount(0);
  // It is still at the same sentence, now in English.
  await expect(page.locator('.s.on')).toContainText('EN Colgó la lira');
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.find((x) => x.text.startsWith('EN Colgó'))).toMatchObject({ voice: 'af_heart', lang: 'en' });
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.getByRole('button', { name: 'Ver el original' }).click();
  await expect(heading(page)).toHaveText('El aedo ciego');
  await expect(page.locator('.s.on')).toHaveText(/^Colgó la lira/);
  // Neither goes back to the server for what it has: it works with it switched off, and in the library there is one book.
  f.down = true;
  await page.reload();
  await page.getByRole('button', { name: 'Ver la traducción' }).click();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  await expect(page.locator('.s.on')).toContainText('EN Colgó la lira');
  expect(Object.keys(f.chores)).toEqual([]);
});

test('la voz espera al párrafo que falta y sigue sola', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 700, seconds: 0.3 });
  await translate(page);
  await expect(page.locator('.s.raw').first()).toBeVisible();
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Traduciendo' })).toBeVisible();
  await expect.poll(() => f.spoken.filter((x) => x.lang === 'en').length, { timeout: 12000 }).toBeGreaterThan(3);
  expect(f.spoken.filter((x) => x.priority === 0 && !x.text.startsWith('EN'))).toEqual([]);
});

test('empieza por donde se va leyendo', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 300 });
  await page.locator('.s', { hasText: 'Colgó la lira' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await translate(page, 'fr');
  await expect(page.locator('.s.on')).toContainText('FR ');
  const o = Object.values(f.chores)[0];
  expect(o.made[0][2]).toContain('Colgó la lira');
});

test('un marcador puesto en un idioma está en el otro', async ({ page }) => {
  await start(page);
  await page.locator('.s', { hasText: 'Colgó la lira' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.keyboard.press('m');
  await expect(page.locator('.s[data-mk]')).toContainText('Colgó la lira');
  await translate(page);
  await expect(page.locator('.s[data-mk]')).toContainText('EN Colgó la lira');
  await page.reload();
  await expect(page.locator('.s[data-mk]')).toContainText('EN Colgó la lira');
  await page.getByRole('button', { name: 'Ver el original' }).click();
  await expect(page.locator('.s[data-mk]')).toHaveText(/^Colgó la lira/);
});

test('descarga la traducción entera y se oye sin servidor', async ({ page }) => {
  const f = await start(page, { turned: 4, turnDelay: 150, turnAhead: 2, seconds: 0.2, bundle: 200 });
  await translate(page);
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Descargar audio' }).click();
  const d = page.getByRole('dialog', { name: 'Descargar audio' });
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  f.down = true;
  await page.reload();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  const before = f.spoken.length;
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.locator('.s.on')).toContainText('EN Se llamaba Demódoco', { timeout: 8000 });
  expect(f.spoken.length).toBe(before);
});

test('dice por qué no puede traducir y deja volver a intentarlo', async ({ page }) => {
  const f = await start(page, { turnError: 'El modelo de lenguaje no ha arrancado.' });
  await translate(page);
  const bar = page.getByRole('status').filter({ hasText: 'no ha arrancado' });
  await expect(bar).toBeVisible();
  f.turnError = null;
  await bar.click();
  await sheet(page).getByRole('button', { name: 'Traducir', exact: true }).click();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
});

test('sin un modelo, dice dónde instalarlo; un servidor antiguo no lo ofrece', async ({ page }) => {
  const f = await start(page, { turns: [] });
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  await expect(sheet(page)).toContainText('instala Hermes o Iris');
  await sheet(page).getByRole('button', { name: 'Motores' }).click();
  await expect(page.getByRole('heading', { name: 'Traducción y personajes' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Hermes/ })).toBeVisible();
  f.turns = null;
  await page.goto('./');
  await page.getByText('El aedo ciego').first().click();
  await expect(heading(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Traducir', exact: true })).toHaveCount(0);
});

test('al volver atrás, lo que falta se traduce primero', async ({ page }) => {
  const f = await start(page, { turnAhead: 3 });
  await tapLast(page);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await translate(page);
  await expect(page.locator('.s.on')).toContainText('EN ');
  await expect(heading(page)).toHaveText('El aedo ciego');
  await heading(page).locator('.s').click();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  await expect.poll(() => f.spoken.at(-1)?.text).toContain('EN ');
});

test('al ver el original, el servidor deja de traducir y suelta la tarjeta', async ({ page }) => {
  const f = await start(page, { turnAhead: 1 });
  await translate(page);
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  expect(Object.keys(f.chores)).toHaveLength(1);
  await page.getByRole('button', { name: 'Ver el original' }).click();
  await expect.poll(() => Object.keys(f.chores)).toEqual([]);
  await tapLast(page);
  await page.getByRole('button', { name: 'Pausar' }).click();
  // Back to it, it goes on from where the reading is now.
  await page.getByRole('button', { name: 'Ver la traducción' }).click();
  await expect(page.locator('.sheet .s').last()).toContainText('EN ');
});

test('retoma el encargo que dejó a medias al cerrarse la aplicación', async ({ page }) => {
  const f = await start(page, { turnAhead: 1 });
  await translate(page);
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  const [job] = Object.values(f.chores);
  await page.reload();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  await tapLast(page);
  await expect(page.locator('.sheet .s').last()).toContainText('EN ');
  expect(Object.values(f.chores)[0]).toBe(job);
});

test('deshacer el borrado devuelve también la traducción', async ({ page }) => {
  const f = await start(page);
  await translate(page);
  await expect(page.locator('.s.raw')).toHaveCount(0);
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await page.getByRole('button', { name: 'Deshacer' }).click();
  f.turns = [];
  await page.getByText('El aedo ciego').first().click();
  await expect(heading(page)).toHaveText('EN El aedo ciego');
});

test('si se quita el modelo, una descarga traducida no detiene a las demás', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 400, turnAhead: 2, seconds: 0.2, bundle: 200 });
  await translate(page);
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Descargar audio' }).click();
  const d = page.getByRole('dialog', { name: 'Descargar audio' });
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toContainText('Traduciendo');
  f.turns = [];
  f.chores = {};
  await page.reload();
  await expect(page.getByText('se ha detenido')).toBeVisible({ timeout: 10000 });
});

test('«Traducir entero» sigue siendo entero al volver a abrir la app', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 250, turnAhead: 2 });
  await translate(page);
  await expect(heading(page)).toHaveText('EN El aedo ciego');
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Traducción' }).click();
  await sheet(page).getByRole('button', { name: 'Traducir entero' }).click();
  await expect.poll(() => Object.values(f.chores)[0]?.whole).toBe(true);
  await page.reload();
  await expect(page.locator('.sheet .s').last()).toContainText('EN ', { timeout: 15000 });
  await expect(page.locator('.s.raw')).toHaveCount(0);
});
