import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { fakeServer, linked, type Fake, type Shelf } from './fake';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(() => expect(errors).toEqual([]));

const shelfOf = (): Shelf => ({ rev: 1, books: {} });
const addText = async (page: Page, title: string, text: string) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(text);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
const story = (who: string) => Array.from({ length: 12 }, (_, i) => `${who} salió al camino por la mañana del día ${i + 1} y no volvió hasta la noche.`).join('\n\n');
const toShelf = (page: Page) => page.locator('.shelves a').nth(1).click();

/** Another person at home, with a phone of their own linked to the same server. */
async function another(browser: Browser, info: TestInfo, shelf: Shelf): Promise<{ page: Page; f: Fake; close: () => Promise<void> }> {
  const context = await browser.newContext(info.project.use as object);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  const f = await fakeServer(page, { shelf });
  await linked(page);
  await page.goto('./');
  return { page, f, close: () => context.close() };
}

test('un libro subido lo abre cualquiera de la casa, cada uno por donde va', async ({ page, browser }, info) => {
  const shelf = shelfOf();
  await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'El viaje de Ana', story('Ana'));
  await addText(page, 'El viaje de Luis', story('Luis'));
  await page.goto('./#/');
  await toShelf(page);
  await expect(page.getByText('Todavía no hay libros en Torre')).toBeVisible();
  await page.getByRole('button', { name: 'Subir libros' }).click();
  await page.locator('dialog').getByText('El viaje de Ana').click();
  await page.getByRole('button', { name: 'Subir 1' }).click();
  await expect(page.locator('.doc h2')).toHaveText('El viaje de Ana');
  // Only what was chosen.
  expect(Object.values(shelf.books).map((b) => b.card.title)).toEqual(['El viaje de Ana']);

  const dad = await another(browser, info, shelf);
  await dad.page.getByRole('button', { name: 'Ver el libro de Torre' }).click();
  await dad.page.getByRole('link', { name: 'Abrir «El viaje de Ana»' }).click();
  await expect(dad.page.locator('.sheet')).toContainText('Ana salió al camino por la mañana del día 1 ');
  await dad.page.locator('.s', { hasText: 'día 7 ' }).click();
  await expect.poll(() => dad.f.spoken.some((x) => x.text.includes('día 7 '))).toBe(true);
  await dad.page.getByRole('button', { name: 'Pausar' }).click();
  await dad.page.getByRole('button', { name: 'Volver' }).click();
  await expect(dad.page.locator('.doc h2')).toHaveText('El viaje de Ana');

  // Where he is up to is his alone.
  await page.goto('./#/');
  await page.getByRole('link', { name: 'Abrir «El viaje de Ana»' }).click();
  await expect(page.locator('.s.on')).toContainText('día 1 ');
  // He already has it: it is not brought twice.
  await toShelf(dad.page);
  await expect(dad.page.locator('.doc').getByText('En tus libros')).toBeAttached();
  await dad.page.getByRole('link', { name: 'Abrir «El viaje de Ana»' }).click();
  await expect(dad.page.locator('.s.on')).toContainText('día ');
  await dad.page.goto('./#/');
  await expect(dad.page.locator('.doc')).toHaveCount(1);
  await dad.close();
});

test('con el interruptor puesto, lo que se añade se sube solo', async ({ page }) => {
  const shelf = shelfOf();
  await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'Privado', story('Nadie'));
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  const also = page.getByRole('switch', { name: /Subir también a Torre/ });
  await expect(also).toHaveAttribute('aria-checked', 'false');
  await also.click();
  await page.locator('dialog').getByRole('button', { name: 'Cerrar' }).click();
  await addText(page, 'Para todos', story('Eva'));
  await expect(page.getByText('«Para todos» ya está en Torre')).toBeVisible();
  expect(Object.values(shelf.books).map((b) => b.card.title)).toEqual(['Para todos']);
  // What the person is doing with it is not anyone else's business.
  expect(Object.keys(Object.values(shelf.books)[0].card)).not.toContain('position');
});

test('un libro que sube otra persona aparece solo, y se va igual', async ({ page, browser }, info) => {
  const shelf = shelfOf();
  await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'El viaje de Ana', story('Ana'));
  const dad = await another(browser, info, shelf);
  await dad.page.goto('./#/shared');
  await expect(dad.page.locator('.doc')).toHaveCount(0);

  await page.goto('./#/');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  // Nobody touches the other phone.
  await expect(dad.page.getByText('El viaje de Ana').first()).toBeVisible();
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Quitar de Torre' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Quitar de Torre' }).click();
  await expect(dad.page.getByText('El viaje de Ana')).toHaveCount(0);
  await dad.close();
});

test('quitarlo del servidor pregunta antes, y quien lo abrió lo conserva', async ({ page, browser }, info) => {
  const shelf = shelfOf();
  await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'El viaje de Ana', story('Ana'));
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  await expect(page.getByText('«El viaje de Ana» ya está en Torre')).toBeVisible();

  const dad = await another(browser, info, shelf);
  await dad.page.getByRole('button', { name: 'Ver el libro de Torre' }).click();
  await dad.page.getByRole('button', { name: 'Más opciones' }).click();
  await dad.page.getByRole('menuitem', { name: 'Añadir a mis libros' }).click();
  await expect(dad.page.getByText('«El viaje de Ana» está en tus libros')).toBeVisible();

  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Quitar de Torre' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Cancelar' }).click();
  expect(Object.keys(shelf.books)).toHaveLength(1);
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Quitar de Torre' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Quitar de Torre' }).click();
  await expect.poll(() => Object.keys(shelf.books).length).toBe(0);
  await expect(page.locator('.doc')).toHaveCount(1);

  await dad.page.goto('./#/');
  await dad.page.reload();
  await dad.page.getByRole('link', { name: 'Abrir «El viaje de Ana»' }).click();
  await expect(dad.page.locator('.sheet')).toContainText('Ana salió');
  await dad.close();
});

test('si el servidor no responde, se sube cuando vuelve', async ({ page }) => {
  const shelf = shelfOf();
  const f = await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'El viaje de Ana', story('Ana'));
  f.down = true;
  await page.goto('./#/');
  await page.reload();
  await toShelf(page);
  await expect(page.getByText('Torre no responde, y sus libros están allí.')).toBeVisible();
  await page.locator('.shelves a').first().click();
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  await expect(page.getByText('Se subirá cuando vuelva')).toBeVisible();
  f.down = false;
  // It is still wanted after closing the app.
  await page.reload();
  await expect.poll(() => Object.keys(shelf.books).length).toBe(1);
});

test('lo que es solo para uno no se sube a un servidor que lo enseñaría a todos', async ({ page }) => {
  const shelf = shelfOf();
  await fakeServer(page, { shelf, open: true });
  await linked(page);
  await page.addInitScript(() => localStorage.setItem('aedo.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('aedo.settings')!), autoShare: true, shareMine: true })));
  await addText(page, 'El secreto', story('Nadie'));
  await expect(page.getByText('«El secreto» no se ha subido')).toBeVisible();
  expect(Object.keys(shelf.books)).toHaveLength(0);
});

test('con un servidor antiguo no hay biblioteca compartida, y dice qué hacer', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await addText(page, 'El viaje de Ana', story('Ana'));
  await page.goto('./#/');
  await expect(page.locator('.doc')).toHaveCount(1);
  await expect(page.locator('.shelves')).toHaveCount(0);
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  await expect(page.getByText('Tu servidor es de una versión anterior')).toBeVisible();
});

test('dice cuántas páginas tiene un libro y por cuál vas', async ({ page }) => {
  await fakeServer(page, { seconds: 5 });
  await linked(page);
  await addText(page, 'Largo', Array.from({ length: 120 }, (_, i) => `Este es el párrafo ${i + 1} de un texto que ocupa varias páginas de un libro impreso.`).join('\n\n'));
  await expect(page.locator('.player')).toContainText('Página 1 de 6');
  // Safari takes a moment to measure the paragraphs that come near, and until then the text moves under the finger.
  const s = page.locator('.s', { hasText: 'párrafo 60 ' });
  for (let i = 0; i < 2; i++) {
    await s.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
  }
  await s.click();
  await expect(page.locator('.player')).toContainText('Página 3 de 6');
  await page.getByRole('button', { name: 'Volver' }).click();
  await expect(page.locator('.doc')).toContainText('Página 3 de 6');
  await expect(page.locator('.resume')).toContainText('Página 3 de 6');
});
