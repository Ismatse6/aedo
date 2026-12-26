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
const show = async (page: Page, what = 'Nada por ahora') => {
  const ask = page.getByRole('dialog', { name: '¿Qué quieres enseñar a la familia?' });
  await ask.getByRole('button', { name: what }).click();
  await expect(ask).toBeHidden();
};
const be = async (page: Page, name: string, what?: string) => {
  await page.goto('./');
  const ask = page.getByRole('dialog', { name: '¿Quién eres?' });
  await ask.getByText(name).click();
  await expect(ask).toBeHidden();
  await show(page, what);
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

test('al enlazar un servidor nuevo se elige para quién es, y en una familia hay que decir quién eres', async ({ page }, info) => {
  test.skip(info.project.name === 'iphone', 'En un móvil no se busca un servidor en el propio aparato');
  const home = homeOf({ use: 'personal', chosen: false });
  await fakeServer(page, { home });
  await page.goto('./#/connect');
  if (info.project.name === 'movil') await page.goto('./#/pair?code=BCDF-2345&server=http://localhost:7333');
  await page.getByRole('button', { name: info.project.name === 'movil' ? 'Seguir en el navegador' : 'Usar este servidor' }).click();
  await page.getByRole('dialog', { name: '¿Quién va a usar Torre?' }).getByText('Familiar').click();
  const who = page.getByRole('dialog', { name: '¿Quién eres?' });
  await expect(who).toBeVisible();
  // Without an answer it does not go away.
  await expect(who.getByRole('button', { name: 'Cerrar' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(who).toBeVisible();
  await who.getByLabel('Tu nombre').fill('Ana');
  await who.getByRole('button', { name: 'Soy yo' }).click();
  await expect(page.locator('.kin')).toContainText('Ana');
  await show(page);
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  expect(home).toMatchObject({ use: 'family', people: [{ name: 'Ana' }] });
});

test('para quién es el servidor lo decide su administrador', async ({ page }) => {
  const home = homeOf({ use: 'personal', chosen: false, owner: false });
  await fakeServer(page, { home });
  await linked(page);
  await page.goto('./#/settings/use');
  await expect(page.getByText('Solo lo decide el administrador del servidor.')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Quién usa Torre' })).toHaveCount(0);
  Object.assign(home, { owner: true, chosen: true });
  await page.reload();
  const uses = page.getByRole('radiogroup', { name: 'Quién usa Torre' });
  await expect(uses.getByRole('radio', { name: /Personal/ })).toBeChecked();
  await uses.getByRole('radio', { name: /Anónimo/ }).click();
  await page.getByRole('dialog', { name: '¿Hacerlo anónimo?' }).getByRole('button', { name: 'Cambiar' }).click();
  await expect(uses.getByRole('radio', { name: /Anónimo/ })).toBeChecked();
  expect(home.use).toBe('anonymous');
});

test('al actualizar, el administrador dice para quién es y cada dispositivo ya enlazado tiene que decir de quién es', async ({ page, browser }, info) => {
  test.slow();
  const home = homeOf({ use: 'personal', chosen: false });
  await fakeServer(page, { home });
  await linked(page);
  const dad = await another(browser, info, { ...home, owner: false });
  await dad.page.goto('./');
  await expect(dad.page.locator('nav').getByRole('link', { name: 'Voz' }).filter({ visible: true })).toBeVisible();
  await expect(dad.page.getByRole('dialog')).toHaveCount(0);
  await dad.close();

  await page.goto('./');
  await page.getByRole('dialog', { name: '¿Quién va a usar Torre?' }).getByRole('radio', { name: /Familiar/ }).click();
  const who = page.getByRole('dialog', { name: '¿Quién eres?' });
  await expect(who.getByRole('button', { name: 'Cerrar' })).toHaveCount(0);
  // Nor by opening the app again.
  await page.reload();
  await who.getByLabel('Tu nombre').fill('Ana');
  await who.getByRole('button', { name: 'Soy yo' }).click();
  await expect(who).toBeHidden();
  await show(page);

  const later = await another(browser, info, home);
  await later.page.goto('./');
  const asked = later.page.getByRole('dialog', { name: '¿Quién eres?' });
  await expect(asked).toContainText('Ana');
  await expect(asked.getByRole('button', { name: 'Cerrar' })).toHaveCount(0);
  await asked.getByText('No estoy en la lista').click();
  await asked.getByLabel('Tu nombre').fill('Papá');
  await asked.getByRole('button', { name: 'Soy yo' }).click();
  await expect(later.page.locator('.kin')).toContainText('Papá');
  await later.close();
});

test('el administrador puede dejar para luego quién usa el servidor', async ({ page }) => {
  await fakeServer(page, { home: homeOf({ use: 'personal', chosen: false }) });
  await linked(page);
  await page.goto('./');
  await page.getByRole('dialog', { name: '¿Quién va a usar Torre?' }).getByRole('button', { name: 'Cerrar' }).click();
  await page.goto('./#/settings/use');
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: 'Quién usa Torre' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('nadie ve nada hasta que uno quiere, y puede guardarse un libro para sí', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  const all = () => JSON.stringify(home.shown);
  await fakeServer(page, { home });
  await linked(page);
  await be(page, 'Ana');
  await addText(page, 'Un análisis', false);
  await addText(page, 'El viaje');
  await addText(page, 'El secreto');
  await page.goto('./#/family');
  await page.waitForTimeout(2000);
  expect(all()).not.toContain('viaje');
  await page.getByRole('switch', { name: /Mis libros/ }).click();
  await expect.poll(all).toContain('El viaje');
  expect(all()).not.toContain('análisis');
  expect(all()).not.toContain('progress');

  const dad = await another(browser, info, home);
  await be(dad.page, 'Papá');
  await dad.page.locator('.kin').getByText('Ana').click();
  await expect(dad.page.locator('.shown')).toHaveCount(2);

  await page.goto('./#/');
  await page.locator('.doc', { hasText: 'El secreto' }).getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'No enseñar a la familia' }).click();
  await expect.poll(all).not.toContain('secreto');
  await page.goto('./#/family');
  await page.getByRole('switch', { name: /Mis libros/ }).click();
  await expect.poll(all).not.toContain('viaje');
  await dad.page.reload();
  await expect(dad.page.getByText('Ana no enseña nada por ahora.')).toBeVisible();
  await dad.close();
});

test('lo que lee cada uno sale en su perfil si quiere, y si no se dice por qué falta', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  await fakeServer(page, { home });
  await linked(page);
  await be(page, 'Ana', 'Solo lo que estoy leyendo');
  // Asked once, whatever is answered.
  await page.reload();
  await expect(page.locator('nav').getByRole('link', { name: 'Familia' }).filter({ visible: true })).toBeVisible();
  await page.goto('./#/family');
  await expect(page.getByRole('switch', { name: /Lo que estoy leyendo/ })).toBeChecked();
  await expect(page.getByRole('switch', { name: /Mis libros/ })).not.toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const dad = await another(browser, info, home);
  await be(dad.page, 'Papá');
  await page.locator('.kin').getByText('Papá').click();
  await expect(page.getByText('Papá no enseña nada por ahora. Se activa en su dispositivo')).toBeVisible();
  await dad.page.goto('./#/family');
  await dad.page.getByRole('switch', { name: /Lo que estoy leyendo/ }).click();
  await expect(page.getByText('No tiene ningún libro a medias.')).toBeVisible();
  await addText(dad.page, 'El viaje');
  // Playwright taps right after scrolling, while Safari is still placing the paragraphs, and it falls between two.
  const far = dad.page.locator('.s', { hasText: 'día 21 ' });
  await far.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await dad.page.waitForTimeout(300);
  await far.click();
  await expect(dad.page.locator('.s.on')).toContainText(/día 2\d/);
  await expect(page.locator('.shown')).toContainText('El viaje', { timeout: 20000 });

  // The server loses it, and it comes back by itself.
  const his = Object.keys(home.who).find((d) => home.who[d] === 'papa')!;
  home.shown[his] = {};
  home.rev++;
  await expect.poll(() => JSON.stringify(home.shown[his]), { timeout: 20000 }).toContain('El viaje');
  await dad.close();
});

test('una nota se puede enseñar si los demás pueden llegar a ella, y nunca sube el libro', async ({ page, browser }, info) => {
  test.slow();
  const home = TWO();
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home, shelf });
  await linked(page);
  await be(page, 'Ana');
  await page.getByRole('radiogroup', { name: 'Al escribir una nota' }).getByRole('radio', { name: 'La familia' }).click();
  await addText(page, 'El viaje');
  const jot = page.getByRole('button', { name: 'Poner una nota en esta frase' });
  const open = page.getByRole('radiogroup', { name: 'Quién la ve' }).getByRole('radio', { name: 'La familia' });
  // Neither the book nor its title are in sight: there is nothing to choose.
  await jot.click();
  await expect(page.locator('dialog')).toContainText('Solo para ti, porque no está en Torre.');
  await expect(open).toHaveCount(0);
  await page.keyboard.press('Escape');

  // They see that she has it, and so the note is in her profile.
  await page.goto('./#/family');
  await page.getByRole('switch', { name: /Mis libros/ }).click();
  await page.goto('./#/');
  await page.getByRole('link', { name: 'Abrir «El viaje»' }).first().click();
  await jot.click();
  await expect(open).toBeChecked();
  await expect(page.locator('dialog')).toContainText('la leerán en tu perfil');
  await page.locator('dialog textarea').fill('Qué madrugador.');
  await page.getByRole('button', { name: 'Guardar' }).click();
  const dad = await another(browser, info, home, shelf);
  await be(dad.page, 'Papá');
  await dad.page.locator('.kin').getByText('Ana').click();
  await expect(dad.page.locator('.slip')).toContainText('Qué madrugador.');
  expect(Object.keys(shelf.books)).toHaveLength(0);

  // Uploaded by hand, the note goes with it by itself, once.
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Todos/ }).click();
  await expect.poll(() => Object.values(shelf.books).flatMap((b) => Object.values(b.notes ?? {}).flatMap((n) => n.notes)).length).toBe(1);
  await expect.poll(() => JSON.stringify(home.shown)).not.toContain('madrugador');
  await dad.page.reload();
  await expect(dad.page.locator('.slip')).toHaveCount(1);
  await dad.page.goto('./#/shared');
  await dad.page.getByRole('link', { name: 'Abrir «El viaje»' }).click();
  await dad.page.locator('.sheet .pin').click();
  await expect(dad.page.getByRole('dialog', { name: 'Nota de Ana' })).toContainText('Qué madrugador.');
  await dad.close();
});

test('el administrador elige quién sube libros y cuántos al día', async ({ page, browser }, info) => {
  test.slow();
  const home = homeOf({ ...TWO(), admins: ['ana'] });
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home, shelf });
  await linked(page);
  await be(page, 'Ana');
  await page.goto('./#/settings/room');
  await page.getByRole('combobox', { name: 'Límite al día por persona' }).selectOption('1');
  await expect.poll(() => shelf.rules?.day).toBe(1);

  // The same house, seen from the device of someone who does not administer it.
  const his = Object.defineProperties({}, { ...Object.fromEntries(Object.keys(home).map((k) => [k, { enumerable: true, get: () => home[k as keyof Home], set: (v) => Object.assign(home, { [k]: v }) }])), owner: { enumerable: true, value: false } }) as Home;
  const dad = await another(browser, info, his, shelf);
  await be(dad.page, 'Papá');
  for (const x of ['Uno', 'Dos', 'Tres']) await addText(dad.page, x, false);
  await dad.page.goto('./#/shared');
  await expect(dad.page.getByText('Hoy puedes subir 1 más, de 1 al día.')).toBeVisible();
  await dad.page.getByRole('button', { name: 'Subir libros' }).click();
  await dad.page.getByRole('button', { name: 'Elegir todos' }).click();
  await dad.page.getByRole('button', { name: 'Subir 3' }).click();
  // The rest keep their turn, and go when there is one.
  await expect(dad.page.getByText('Hay 2 en espera')).toBeVisible();
  expect(Object.keys(shelf.books)).toHaveLength(1);
  await page.getByRole('combobox', { name: 'Límite al día por persona' }).selectOption('5');
  await expect.poll(() => Object.keys(shelf.books).length, { timeout: 15000 }).toBe(3);
  await expect(dad.page.getByText('Hoy puedes subir 2 más, de 5 al día.')).toBeVisible();

  await page.getByRole('radio', { name: 'Quien yo elija' }).click();
  const him = page.getByRole('switch', { name: /Papá/ });
  await expect(him).toContainText('Hoy ha subido 3');
  await expect(him).toBeChecked();
  await him.click();
  await expect(him).not.toBeChecked();
  await expect(dad.page.getByText('En Torre solo sube libros quien elige su administrador.')).toBeVisible();
  await expect(dad.page.getByRole('button', { name: 'Subir libros' })).toHaveCount(0);
  await addText(dad.page, 'Cuatro', false);
  await dad.page.goto('./#/');
  await dad.page.locator('.doc', { hasText: 'Cuatro' }).getByRole('button', { name: 'Más opciones' }).click();
  await expect(dad.page.getByRole('menuitem', { name: 'Detalles' })).toBeVisible();
  await expect(dad.page.getByRole('menuitem', { name: 'Subir a Torre' })).toHaveCount(0);
  await dad.page.goto('./#/settings/room');
  await expect(dad.page.getByText('En Torre solo sube libros')).toBeVisible();
  await expect(dad.page.getByRole('combobox')).toHaveCount(0);
  await dad.close();
});

test('cada uno quita solo los libros que ha subido, y el administrador cualquiera', async ({ page, browser }, info) => {
  test.slow();
  const home = homeOf({ use: 'personal', owner: false });
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { home, shelf });
  await linked(page);
  await addText(page, 'El viaje', false);
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Subir a Torre' }).click();
  await expect.poll(() => Object.keys(shelf.books).length).toBe(1);
  const menu = async (p: Page) => {
    await p.goto('./#/shared');
    await p.locator('.doc', { hasText: 'El viaje' }).getByRole('button', { name: 'Más opciones' }).click();
    await expect(p.getByRole('menuitem', { name: 'Descargar audio' })).toBeVisible();
    return p.getByRole('menuitem', { name: 'Quitar de Torre' });
  };
  await expect(await menu(page)).toBeVisible();

  const dad = await another(browser, info, home, shelf);
  await expect(await menu(dad.page)).toHaveCount(0);
  await dad.close();

  const boss = await another(browser, info, { ...home, owner: true }, shelf);
  await (await menu(boss.page)).click();
  await boss.page.locator('dialog').getByRole('button', { name: 'Quitar de Torre' }).click();
  await expect.poll(() => Object.keys(shelf.books).length).toBe(0);
  await boss.close();
});

test('los libros tienen un límite de espacio, y el administrador lo amplía', async ({ page }) => {
  const shelf: Shelf = { rev: 1, limit: 1e9, books: {} };
  const home = homeOf({ use: 'personal', owner: false });
  await fakeServer(page, { home, shelf });
  await linked(page);
  for (const x of ['Uno', 'Dos', 'Tres']) await addText(page, x, false);
  await page.goto('./#/shared');
  await page.getByRole('button', { name: 'Subir libros' }).click();
  await page.getByRole('button', { name: 'Elegir todos' }).click();
  await page.getByRole('button', { name: 'Subir 3' }).click();
  // Said once, not once for each book.
  await expect(page.getByText('Quedan 2 libros sin subir. Los libros han llegado al límite.')).toBeVisible();
  await page.goto('./#/settings/room');
  await expect(page.locator('.pref').getByText('1 GB de 1 GB')).toBeVisible();
  await expect(page.getByText('No caben más.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Límite de espacio' })).toHaveCount(0);
  home.owner = true;
  await page.reload();
  await page.getByRole('combobox', { name: 'Límite de espacio' }).selectOption('250');
  await expect(page.locator('.pref').getByText('1 GB de 250 GB')).toBeVisible();
  expect(shelf.limit).toBe(250e9);
});

test('administra una persona, y puede hacer que otra también', async ({ page, browser }, info) => {
  test.slow();
  const home = homeOf({ ...TWO(), admins: ['ana'] });
  await fakeServer(page, { home });
  await linked(page);
  await be(page, 'Ana');
  const row = (p: Page, name: string) => p.locator('.kin li', { hasText: name });
  await expect(row(page, 'Ana')).toContainText('Administrador');
  await expect(row(page, 'Papá')).not.toContainText('Administrador');

  const dad = await another(browser, info, { ...home, owner: false });
  await be(dad.page, 'Papá');
  await row(dad.page, 'Ana').click();
  await expect(dad.page.getByRole('heading', { name: 'Ana' })).toBeVisible();
  await expect(dad.page.getByRole('button', { name: 'Más opciones' })).toHaveCount(0);
  await dad.page.goto('./#/settings/use');
  await expect(dad.page.getByText('Lo decide quien administra el servidor: Ana.')).toBeVisible();

  await row(page, 'Papá').click();
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Hacer administrador' }).click();
  await page.getByRole('dialog', { name: '¿Que Papá administre Torre?' }).getByRole('button', { name: 'Hacer administrador' }).click();
  await expect.poll(() => home.admins).toEqual(['ana', 'papa']);
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem', { name: 'Quitar de la familia' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Dejar de ser administrador' }).click();
  await expect.poll(() => home.admins).toEqual(['ana']);
  // Whoever administers it also changes the name of the others, and takes them off the family.
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Cambiar nombre y color' }).click();
  await page.getByLabel('Su nombre').fill('Padre');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Padre' })).toBeVisible();
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Quitar de la familia' }).click();
  await expect(page.getByRole('dialog')).toContainText('volverán a preguntar de quién son');
  await page.getByRole('dialog').getByRole('button', { name: 'Quitar de la familia' }).click();
  await expect(page.locator('.kin li')).toHaveCount(1);
  await dad.page.reload();
  await expect(dad.page.getByRole('dialog', { name: '¿Quién eres?' })).toBeVisible();
  await dad.close();
  // One's own is not taken away, and leaving the device to someone else has a warning.
  await page.goto('./#/family/ana');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Cambiar nombre y color']);
  await page.keyboard.press('Escape');
  await page.goto('./#/family');
  await page.getByRole('button', { name: 'Este dispositivo es de otra persona' }).click();
  await expect(page.getByRole('dialog')).toContainText('dejará de administrarlo');
});

test('los motores de voz son cosa del administrador', async ({ page }) => {
  const home = homeOf({ use: 'personal', owner: false });
  const f = await fakeServer(page, { home, reader: 'available', pages: [['Una página']] });
  await linked(page);
  await page.goto('./#/voice');
  await expect(page.getByRole('button', { name: /^Dora/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Motores de voz/ })).toHaveCount(0);
  await page.goto('./#/settings');
  await expect(page.getByRole('link', { name: /Quién lo usa/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Motores de voz/ })).toHaveCount(0);
  await page.goto('./#/settings/engines');
  await expect(page.getByText('Solo lo decide el administrador del servidor.')).toBeVisible();
  // Nor does a photo install the reader: whoever can is said.
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('dialog input[type=file]').first().setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: pixel });
  await expect(page.locator('.toast')).toContainText('Lo instala su administrador');
  expect(f.reader).toBe('available');

  home.owner = true;
  await page.goto('./#/settings/engines');
  await page.reload();
  await page.locator('.eng', { hasText: 'Lector de escaneados' }).getByRole('button', { name: 'Instalar' }).click();
  await expect.poll(() => f.reader).toBe('installed');
  await expect(page.locator('.eng', { hasText: 'Kokoro' })).toContainText('Activo');
});
