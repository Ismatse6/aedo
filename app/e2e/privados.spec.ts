import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { fakeServer, homeOf, linked, type Home, type Shelf } from './fake';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(() => expect(errors).toEqual([]));

const story = (who: string) => Array.from({ length: 60 }, (_, i) => `${who} salió al camino por la mañana del día ${i + 1} y no volvió hasta la noche.`).join('\n\n');
const addText = async (page: Page, title: string, book = true) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(story(title));
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
  if (!book) return;
  // A pasted text is only a document until its person says that it is a book.
  await page.locator('.bar').getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Detalles' }).click();
  await page.getByRole('button', { name: 'Editar' }).first().click();
  await page.locator('dialog').getByRole('radio', { name: 'Libro' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await page.keyboard.press('Escape');
};
const be = async (page: Page, name: string) => {
  await page.goto('./');
  const ask = page.getByRole('dialog', { name: '¿Quién eres?' });
  await ask.getByText(name).click();
  await expect(ask).toBeHidden();
  await page.getByRole('dialog', { name: '¿Qué quieres enseñar a la familia?' }).getByRole('button', { name: 'Nada por ahora' }).click();
};
async function another(browser: Browser, info: TestInfo, home: Home, shelf: Shelf | null = null) {
  const context = await browser.newContext(info.project.use as object);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await fakeServer(page, { home, shelf });
  await linked(page);
  return { page, close: () => context.close() };
}
const TWO = () => homeOf({ people: [{ id: 'ana', name: 'Ana', color: 1 }, { id: 'papa', name: 'Papá', color: 2 }] });

const menu = async (page: Page, title: string, item: string) => {
  await page.locator('.doc', { hasText: title }).getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: item }).click();
};
const cards = (shelf: Shelf) => Object.values(shelf.books).map((b) => `${b.card.title}${b.private ? ' (privado)' : ''}`).sort();

test('un libro subido solo para mí no lo ve nadie más, ni en mi perfil, hasta que quiero', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home: { ...home, owner: false }, shelf });
  await linked(page);
  await be(page, 'Ana');
  await addText(page, 'El viaje');
  await addText(page, 'El secreto');
  await page.goto('./#/');
  await menu(page, 'El secreto', 'Subir a Torre');
  const ask = page.getByRole('dialog', { name: 'Subir a Torre' });
  await ask.getByText('Solo yo').click();
  await expect.poll(() => cards(shelf)).toEqual(['El secreto (privado)']);
  await menu(page, 'El viaje', 'Subir a Torre');
  await ask.getByText('Todos').click();
  await expect.poll(() => cards(shelf)).toEqual(['El secreto (privado)', 'El viaje']);
  await page.goto('./#/family');
  await page.getByRole('switch', { name: /Mis libros/ }).click();
  await expect.poll(() => JSON.stringify(home.shown)).toContain('El viaje');
  expect(JSON.stringify(home.shown)).not.toContain('secreto');
  await page.goto('./#/shared');
  await expect(page.locator('.doc')).toHaveCount(2);
  await expect(page.locator('.doc', { hasText: 'Solo lo ves tú' })).toHaveCount(1);
  await expect(page.locator('.doc', { hasText: 'Solo lo ves tú' })).toContainText('El secreto');

  const dad = await another(browser, info, home, shelf);
  await be(dad.page, 'Papá');
  await dad.page.goto('./#/shared');
  await expect(dad.page.locator('.doc h2')).toHaveText(['El viaje']);

  // Its notes stay at home too.
  await page.getByRole('link', { name: 'Abrir «El secreto»' }).click();
  await page.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
  await expect(page.locator('dialog textarea')).toBeVisible();
  await expect(page.getByRole('switch', { name: /familia/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto('./#/shared');
  await menu(page, 'El secreto', 'Que lo vean todos');
  await expect(dad.page.locator('.doc')).toHaveCount(2);
  await expect.poll(() => JSON.stringify(home.shown)).toContain('El secreto');
  await menu(page, 'El secreto', 'Que solo lo vea yo');
  await expect(dad.page.locator('.doc h2')).toHaveText(['El viaje']);
  await expect.poll(() => JSON.stringify(home.shown)).not.toContain('El secreto');

  // Taken off the server, the family still has no reason to know about it.
  await menu(page, 'El secreto', 'Quitar de Torre');
  await page.locator('dialog').getByRole('button', { name: 'Quitar de Torre' }).click();
  await expect.poll(() => cards(shelf)).toEqual(['El viaje']);
  await page.waitForTimeout(1000);
  expect(JSON.stringify(home.shown)).not.toContain('El secreto');
  await dad.close();
});

test('al subir varios, y con lo que se sube solo, se elige y se recuerda quién los ve', async ({ page }) => {
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home: TWO(), shelf });
  await linked(page);
  await be(page, 'Ana');
  await addText(page, 'Uno', false);
  await page.goto('./#/shared');
  await page.getByRole('button', { name: 'Subir libros' }).click();
  const see = page.locator('dialog').getByRole('radiogroup', { name: '¿Quién lo ve?' });
  await expect(see.getByRole('radio', { name: 'Todos' })).toBeChecked();
  await see.getByRole('radio', { name: 'Solo yo' }).click();
  await page.locator('dialog .cand', { hasText: 'Uno' }).click();
  await page.getByRole('button', { name: 'Subir 1' }).click();
  await expect.poll(() => cards(shelf)).toEqual(['Uno (privado)']);
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('switch', { name: /Subir también a Torre/ }).click();
  await expect(see.getByRole('radio', { name: 'Solo yo' })).toBeChecked();
  await page.keyboard.press('Escape');
  await addText(page, 'Dos', false);
  await expect.poll(() => cards(shelf)).toEqual(['Dos (privado)', 'Uno (privado)']);
});

test('otro dispositivo que dice ser de alguien no ve sus libros privados hasta que lo confirma', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  home.owner = false;
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home, shelf });
  await linked(page);
  await be(page, 'Ana');
  await addText(page, 'El secreto', false);
  await page.goto('./#/');
  await menu(page, 'El secreto', 'Subir a Torre');
  await page.getByRole('dialog').getByText('Solo yo').click();
  await expect.poll(() => cards(shelf)).toEqual(['El secreto (privado)']);

  const pad = await another(browser, info, home, shelf);
  await be(pad.page, 'Ana');
  await expect(pad.page.getByText('Falta confirmar que eres Ana')).toBeVisible();
  await pad.page.goto('./#/shared');
  await expect(pad.page.getByText('Todavía no hay libros en Torre')).toBeVisible();

  await page.getByRole('link', { name: 'Familia' }).filter({ visible: true }).click();
  await expect(page.locator('.claim')).toContainText('«iPad» dice que es tuyo');
  await page.getByRole('button', { name: 'Sí, es mío' }).click();
  await expect(page.locator('.claim')).toHaveCount(0);
  await expect(pad.page.locator('.doc h2')).toHaveText('El secreto');
  // The card is the same one there, and it opens.
  await pad.page.getByRole('link', { name: 'Abrir «El secreto»' }).click();
  await expect(pad.page.locator('.sheet')).toContainText('El secreto salió');
  await pad.close();
});

test('el administrador sabe lo que ocupan los libros privados, no cuáles son, y puede quitarlos', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home, shelf });
  await linked(page);
  await be(page, 'Papá');
  const ana = await another(browser, info, { ...home, owner: false }, shelf);
  await be(ana.page, 'Ana');
  await addText(ana.page, 'El secreto', false);
  await ana.page.goto('./#/');
  await menu(ana.page, 'El secreto', 'Subir a Torre');
  await ana.page.getByRole('dialog').getByText('Solo yo').click();
  await expect.poll(() => cards(shelf)).toEqual(['El secreto (privado)']);
  await ana.close();

  await page.goto('./#/settings/room');
  await expect(page.getByText('Incluye 1 libro privado: 1 GB')).toBeVisible();
  await page.getByRole('button', { name: 'Ver', exact: true }).click();
  const list = page.getByRole('dialog', { name: 'Libros privados' });
  await expect(list).toContainText('Libro privado de Ana');
  await expect(list).not.toContainText('secreto');
  await list.getByRole('button', { name: 'Eliminar' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Quitar de Torre' }).click();
  await expect.poll(() => cards(shelf)).toEqual([]);
});

test('cómo se ve la biblioteca del servidor lo decide el administrador, para todos', async ({ page, browser }, info) => {
  const home = homeOf({ use: 'personal' });
  const card = (title: string, author: string, added: number) => ({ card: { title, author, kind: 'epub', lang: 'es', form: 'book', chars: 9000, chapterOffsets: [0], by: 'Este', added, size: 1 }, chapters: [], parts: [], files: {} });
  const shelf: Shelf = { rev: 1, books: { a: card('Rayuela', 'Julio Cortázar', 1), b: card('Dune', 'Frank Herbert', 2), c: card('Bestiario', 'Julio Cortázar', 3) } };
  await fakeServer(page, { home, shelf });
  await linked(page);
  const dad = await another(browser, info, { ...home, owner: false }, shelf);
  await dad.page.goto('./#/shared');
  await expect(dad.page.locator('.doc h2')).toHaveText(['Bestiario', 'Dune', 'Rayuela']);
  await expect(dad.page.locator('.group')).toHaveCount(0);

  await page.goto('./#/shared');
  await page.getByRole('button', { name: 'Cómo se ve' }).click();
  await page.getByRole('radiogroup', { name: 'Agrupar por: Torre' }).getByRole('radio', { name: 'Autor' }).click();
  await expect(dad.page.locator('.group h2')).toHaveText(['Julio Cortázar', 'Frank Herbert']);
  await page.getByRole('radiogroup', { name: 'Cómo se ven los libros: Torre' }).getByRole('radio', { name: 'Lista' }).click();
  await expect(dad.page.locator('.grid.list .doc')).toHaveCount(3);
  expect(shelf.view).toEqual({ group: 'author', sort: 'recent', layout: 'list' });
  // Someone else may put them in another order for a while, and nothing more.
  await dad.page.getByRole('button', { name: /^Ordenar por/ }).click();
  await dad.page.getByRole('menuitemradio', { name: 'Título' }).click();
  await expect(dad.page.locator('.doc h2')).toHaveText(['Bestiario', 'Rayuela', 'Dune']);
  await expect(dad.page.getByRole('button', { name: 'Cómo se ve' })).toHaveCount(0);
  expect(shelf.view).toMatchObject({ sort: 'recent' });
  await dad.close();
});
