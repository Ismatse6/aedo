import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { carry, fakeServer, linked, tap, type Carry, type Fake } from './fake';

// Two devices take turns in each of these, and a busy computer needs more than the usual half minute.
test.describe.configure({ timeout: 60000 });

const errors: string[] = [];
const contexts: BrowserContext[] = [];
test.beforeEach(() => void (errors.length = 0));
test.afterEach(async () => {
  // Left open, they all add up until the browser falls over.
  for (const c of contexts.splice(0)) await c.close();
  expect(errors).toEqual([]);
});

const story = Array.from({ length: 80 }, (_, i) => `En el día ${i + 1} salió al camino por la mañana y no volvió hasta que se hizo de noche.`).join('\n\n');
async function device(browser: Browser, info: TestInfo, sync: Carry, seconds = 20): Promise<{ page: Page; fake: Fake }> {
  const context = await browser.newContext(info.project.use as object);
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  const fake = await fakeServer(page, { sync, seconds });
  await linked(page);
  return { page, fake };
}
const add = async (page: Page, title = 'El camino') => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(story);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
const turnOn = async (page: Page, who?: string) => {
  await page.goto('./#/settings/sync');
  await page.getByRole('switch', { name: 'Sincronizar este dispositivo' }).click();
  const ask = page.getByRole('dialog', { name: '¿Sincronizar este dispositivo?' });
  await expect(ask).toContainText('sin cifrar');
  await ask.getByRole('button', { name: who ?? 'Activar' }).click();
};
const open = async (page: Page) => {
  await page.goto('./#/');
  await page.getByRole('link', { name: /El camino/ }).first().click();
  await expect(page.locator('.sheet')).toBeVisible();
};
/** Goes on from a sentence. */
const go = async (page: Page, n: number) => {
  await tap(page, n);
  await expect(page.locator('.s.on')).toContainText(`día ${n + 1} `);
};
/** Goes to a sentence without leaving it playing. */
const goTo = async (page: Page, n: number) => {
  await go(page, n);
  await page.getByRole('button', { name: 'Pausar' }).click();
};
const at = (c: Carry) => (Object.values(c.books)[0]?.stop as { block?: number } | undefined)?.block;

test('el segundo dispositivo espera a que el primero lo acepte, y sigue por donde iba', async ({ browser }, info) => {
  const sync = carry();
  const { page: phone } = await device(browser, info, sync);
  await add(phone);
  await goTo(phone, 30);
  await turnOn(phone);
  await expect(phone.getByText(/^Al día/)).toBeVisible();
  await expect.poll(() => at(sync)).toBe(30);
  const { page: tablet } = await device(browser, info, sync);
  await add(tablet);
  await turnOn(tablet, 'Aparato 1');
  await expect(tablet.getByText('Falta que aceptes este dispositivo')).toBeVisible();
  expect(Object.values(sync.books)).toHaveLength(1);
  const ask = phone.getByRole('dialog', { name: '¿Este dispositivo es tuyo?' });
  await ask.getByRole('button', { name: 'Sí, es mío' }).click();
  await expect(tablet.getByText(/^Al día/)).toBeVisible({ timeout: 10000 });
  await open(tablet);
  await expect(tablet.locator('.s.on')).toContainText('día 31 ');
  // And what is read here goes back there, where the book is not open.
  await goTo(tablet, 60);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(60);
  await open(phone);
  await expect(phone.locator('.s.on')).toContainText('día 61 ');
});

/** Two devices that already sync, with the same book. */
async function pair(browser: Browser, info: TestInfo) {
  const sync = carry();
  const [a, b] = [await device(browser, info, sync), await device(browser, info, sync)];
  await add(a.page);
  await turnOn(a.page);
  await expect(a.page.getByText(/^Al día/)).toBeVisible();
  await add(b.page);
  await turnOn(b.page, 'Aparato 1');
  await a.page.getByRole('dialog').getByRole('button', { name: 'Sí, es mío' }).click();
  await expect(b.page.getByText(/^Al día/)).toBeVisible({ timeout: 10000 });
  return { sync, a: a.page, b: b.page, off: (on: boolean) => void (b.fake.down = on) };
}

test('dice de dónde viene el punto y deja volver al de aquí', async ({ browser }, info) => {
  const { sync, a, b } = await pair(browser, info);
  await open(b);
  await goTo(b, 10);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(10);
  await open(a);
  await expect(a.locator('.s.on')).toContainText('día 11 ', { timeout: 10000 });
  await goTo(a, 70);
  // It is open there, and nobody is listening: it goes by itself.
  await expect(b.locator('.s.on')).toContainText('día 71 ', { timeout: 10000 });
  await b.getByRole('button', { name: 'Volver a donde estaba' }).click();
  await expect(b.locator('.s.on')).toContainText('día 11 ');
  await expect(a.locator('.s.on')).toContainText('día 11 ', { timeout: 10000 });
  // With the book closed, it is said when it is opened.
  await a.goto('./#/');
  await expect(a.getByRole('heading', { name: 'El camino' }).first()).toBeVisible();
  await a.evaluate(() => location.reload());
  await goTo(b, 50);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(50);
  await a.waitForTimeout(1500);
  await open(a);
  await expect(a.locator('.s.on')).toContainText('día 51 ');
  await expect(a.getByText('Sigues por donde lo dejaste en «Aparato 2»')).toBeVisible();
});

test('abrir un libro no cuenta como leerlo, y a quien escucha no se le mueve', async ({ browser }, info) => {
  const { sync, a, b } = await pair(browser, info);
  await open(a);
  await goTo(a, 40);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(40);
  await open(b);
  await expect(b.locator('.s.on')).toContainText('día 41 ', { timeout: 10000 });
  await b.waitForTimeout(3000);
  expect((Object.values(sync.books)[0].stop as { by: string }).by).toBe('Aparato 1');
  await b.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(b.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await goTo(a, 5);
  await expect(b.getByText('En «Aparato 1» has seguido por otro sitio')).toBeVisible({ timeout: 10000 });
  await expect(b.locator('.s.on')).toContainText(/día 4[01] /);
});

test('las notas y los marcadores se juntan, y lo borrado no vuelve', async ({ browser }, info) => {
  // Two devices that wait for each other many times.
  test.slow();
  const { a, b } = await pair(browser, info);
  const note = async (page: Page, n: number, text: string) => {
    await goTo(page, n);
    await page.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
    await page.getByPlaceholder('Lo que quieras recordar').fill(text);
    await page.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  };
  const mark = (page: Page) => page.getByRole('button', { name: 'Marcapáginas', exact: true });
  await open(a);
  await open(b);
  await note(a, 3, 'Lo del móvil');
  await expect(b.locator('.pin')).toHaveCount(1, { timeout: 10000 });
  await note(b, 20, 'Lo de la tableta');
  await expect(a.locator('.pin')).toHaveCount(2, { timeout: 10000 });
  await mark(a).click();
  await expect(mark(b)).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
  await mark(b).click();
  await expect(mark(a)).toHaveAttribute('aria-pressed', 'false', { timeout: 10000 });
  await b.locator('.pin').first().click();
  await b.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(a.locator('.pin')).toHaveCount(1, { timeout: 10000 });
  // It is noted down that both things were taken away: if they came back from a copy, it would have to be said again.
  const gone = () => a.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('aedo'); r.onsuccess = () => ok(r.result); });
    const all = db.transaction('docs').objectStore('docs').getAll();
    await new Promise((ok) => { all.onsuccess = ok; });
    db.close();
    return Object.keys((all.result as { gone?: object }[])[0].gone ?? {}).length;
  });
  await expect.poll(gone).toBe(2);
  await b.getByRole('button', { name: 'Deshacer' }).last().click();
  await expect(a.locator('.pin')).toHaveCount(2, { timeout: 10000 });
  // What is corrected here is corrected there.
  await a.locator('.pin').first().click();
  await a.getByPlaceholder('Lo que quieras recordar').fill('Corregida');
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(b.getByRole('button', { name: /Corregida/ })).toBeVisible({ timeout: 10000 });
});

test('una nota abierta aquí no deshace lo que se hace con ella en otro dispositivo', async ({ browser }, info) => {
  // Two devices that wait for each other many times.
  test.slow();
  const { a, b } = await pair(browser, info);
  const field = (page: Page) => page.getByPlaceholder('Lo que quieras recordar');
  await open(a);
  await open(b);
  await goTo(a, 3);
  await a.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
  await field(a).fill('Primera');
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await b.locator('.pin').first().click({ timeout: 10000 });
  await a.locator('.pin').first().click();
  await field(a).fill('Segunda');
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(field(b)).toHaveValue('Segunda', { timeout: 10000 });
  await a.locator('.pin').first().click();
  await a.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(b.locator('.pin')).toHaveCount(0, { timeout: 10000 });
  // Closing it without having written anything does not bring it back.
  await b.keyboard.press('Escape');
  await b.waitForTimeout(3000);
  await expect(b.locator('.pin')).toHaveCount(0);
  await expect(a.locator('.pin')).toHaveCount(0);
  // What was being written when it was deleted there stays, as a note that only this person reads.
  await goTo(a, 5);
  await a.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
  await field(a).fill('Otra');
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await b.locator('.pin').first().click({ timeout: 10000 });
  await field(b).fill('A medias');
  await a.locator('.pin').first().click();
  await a.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(b.locator('.pin')).toHaveCount(0, { timeout: 10000 });
  await b.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await a.locator('.pin').first().click({ timeout: 10000 });
  await expect(field(a)).toHaveValue('A medias');
  await expect(b.locator('.pin')).toHaveCount(1);
});

test('lo terminado en otro dispositivo sigue terminado, y al volver a activarlo no falta nada', async ({ browser }, info) => {
  const { sync, a, b } = await pair(browser, info);
  await open(b);
  await goTo(b, 10);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(10);
  await open(a);
  await expect(a.locator('.s.on')).toContainText('día 11 ', { timeout: 10000 });
  await go(a, 79);
  // The fake voice takes long: what is left of the last sentence is skipped.
  await a.getByRole('button', { name: 'Frase siguiente' }).click();
  const done = () => (Object.values(sync.books)[0].stop as { done?: number }).done;
  await expect.poll(done, { timeout: 10000 }).toBeTruthy();
  await expect(b.locator('.s.on')).toContainText('día 80 ', { timeout: 10000 });
  await b.goto('./#/');
  await b.waitForTimeout(3000);
  expect(done()).toBeTruthy();
  for (const page of [a, b]) {
    await page.goto('./#/settings/sync');
    await page.getByRole('switch', { name: 'Sincronizar este dispositivo' }).click();
    await expect(page.getByRole('switch', { name: 'Sincronizar este dispositivo' })).toHaveAttribute('aria-checked', 'false');
  }
  // The last one out takes everything with it.
  sync.books = {};
  sync.rev = 0;
  await turnOn(a);
  await expect.poll(() => Object.keys(sync.books).length, { timeout: 10000 }).toBe(1);
});

test('no sale nada de aquí hasta que se activa, y un servidor anterior no lo ofrece', async ({ browser, page }, info) => {
  const sync = carry();
  const { page: phone, fake } = await device(browser, info, sync);
  await add(phone);
  await goTo(phone, 12);
  await phone.waitForTimeout(2500);
  expect(sync.books).toEqual({});
  await turnOn(phone);
  await expect(phone.getByText(/^Al día/)).toBeVisible();
  await phone.getByRole('switch', { name: 'Sincronizar este dispositivo' }).click();
  await expect(phone.getByRole('switch', { name: 'Sincronizar este dispositivo' })).toHaveAttribute('aria-checked', 'false');
  expect(fake.sync!.on).toEqual([]);
  await fakeServer(page);
  await linked(page);
  await page.goto('./#/settings');
  await expect(page.getByRole('link', { name: /Conexión y dispositivos/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Sincronización/ })).toHaveCount(0);
});

test('empieza en cuanto se activa y se apaga sin avisos, aunque el servidor lo diga por otro lado antes de contestar', async ({ browser }, info) => {
  const sync = { ...carry(), slow: 1500 };
  const { page } = await device(browser, info, sync);
  await add(page);
  await goTo(page, 12);
  await page.waitForTimeout(2500);
  await turnOn(page);
  await expect(page.getByText(/^Al día/)).toBeVisible({ timeout: 10000 });
  expect(Object.keys(sync.books)).toHaveLength(1);
  const on = page.getByRole('switch', { name: 'Sincronizar este dispositivo' });
  await on.click();
  await expect(on).toHaveAttribute('aria-checked', 'false', { timeout: 10000 });
  await expect(page.getByText(/ha dejado de sincronizarse/)).toHaveCount(0);
});

const jot = async (page: Page, n: number, text: string) => {
  await goTo(page, n);
  await page.getByRole('button', { name: 'Poner una nota en esta frase' }).click();
  await page.getByPlaceholder('Lo que quieras recordar').fill(text);
  await page.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
};

test('lo escrito sin conexión llega aunque después se borre el libro', async ({ browser }, info) => {
  const { a, b, off } = await pair(browser, info);
  await open(a);
  await jot(a, 3, 'La que se borra');
  await open(b);
  await expect(b.locator('.pin')).toHaveCount(1, { timeout: 10000 });
  off(true);
  await b.locator('.pin').first().click();
  await b.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await jot(b, 20, 'La que se queda');
  await b.goto('./#/');
  await b.locator('.doc').getByRole('button', { name: 'Más opciones' }).click();
  await b.getByRole('menuitem', { name: 'Eliminar' }).click();
  await b.getByRole('dialog', { name: /notas/i }).getByRole('button', { name: 'Eliminar' }).click();
  await expect(b.getByRole('link', { name: /El camino/ })).toHaveCount(0);
  off(false);
  await b.evaluate(() => location.reload());
  await expect(a.getByRole('button', { name: /La que se queda/ })).toBeVisible({ timeout: 15000 });
  await expect(a.locator('.pin')).toHaveCount(1);
  // And if the book comes back, so does its note.
  await add(b);
  await expect(b.getByRole('button', { name: /La que se queda/ })).toBeVisible({ timeout: 10000 });
});

test('el mismo libro dos veces en un dispositivo no pierde las notas de ninguno', async ({ browser }, info) => {
  const { a, b } = await pair(browser, info);
  await open(b);
  await jot(b, 3, 'En el primero');
  await add(b, 'El camino, otra vez');
  await jot(b, 20, 'En el segundo');
  await open(a);
  await expect(a.locator('.pin')).toHaveCount(2, { timeout: 10000 });
  // What is corrected there stays in the one that has it.
  await a.locator('.pin').first().click();
  await a.getByPlaceholder('Lo que quieras recordar').fill('Corregida');
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await b.waitForTimeout(2500);
  await expect(b.locator('.pin')).toHaveCount(1);
  await b.goto('./#/');
  await b.locator('.doc').filter({ hasNotText: 'otra vez' }).getByRole('link').first().click();
  await expect(b.getByRole('button', { name: /Corregida/ })).toBeVisible({ timeout: 10000 });
});

test('una nota que se lee desde otro dispositivo se cierra también desde el que no comparte el libro', async ({ browser }, info) => {
  const { sync, a } = await pair(browser, info);
  await open(a);
  await goTo(a, 5);
  await expect.poll(() => at(sync), { timeout: 10000 }).toBe(5);
  const [book] = Object.values(sync.books);
  const then = Date.now() - 60000;
  Object.assign(book, { rev: ++sync.rev, from: 'otro', notes: { x: { id: 'x', text: 'A la vista', at: then, edited: then, shown: then, open: true, place: { chapter: 0, block: 2, from: 0, last: 2, to: 5 }, quote: 'En el' } } });
  await a.locator('.pin').first().click({ timeout: 10000 });
  const share = a.getByRole('switch', { name: 'Que puedan leerla los demás' });
  await expect(share).toHaveAttribute('aria-checked', 'true');
  await share.click();
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect.poll(() => book.notes.x.open, { timeout: 10000 }).toBeFalsy();
  await a.locator('.pin').first().click();
  await expect(a.locator('dialog')).toBeVisible();
  await expect(share).toHaveCount(0);
});

test('lo que se escribe en privado no lo abre lo que se hace con la nota en otro dispositivo', async ({ browser }, info) => {
  const { sync, a } = await pair(browser, info);
  await open(a);
  await jot(a, 3, 'Primera');
  await expect.poll(() => Object.values(Object.values(sync.books)[0]?.notes ?? {}).length, { timeout: 10000 }).toBe(1);
  const [book] = Object.values(sync.books);
  const [id] = Object.keys(book.notes);
  const there = (change: object) => {
    const now = Date.now();
    Object.assign(book, { rev: ++sync.rev, from: 'otro', notes: { [id]: { ...book.notes[id], shown: now, ...change } } });
  };
  // The screen goes off: what was being written is saved without anyone pressing anything.
  const away = async () => {
    await a.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'visibilityState');
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  const field = a.getByPlaceholder('Lo que quieras recordar');
  const share = a.getByRole('switch', { name: 'Que puedan leerla los demás' });
  // It is opened there while something else is being written here.
  await a.locator('.pin').first().click();
  await field.fill('Solo para mí');
  there({ open: true });
  await expect(share).toHaveAttribute('aria-checked', 'false', { timeout: 10000 });
  await away();
  await expect.poll(() => book.notes[id], { timeout: 10000 }).toMatchObject({ text: 'Solo para mí' });
  expect(book.notes[id].open).toBeFalsy();
  // It is opened here, without saving, and there it gets another text that is private.
  there({ open: true });
  await expect(share).toHaveAttribute('aria-checked', 'true', { timeout: 10000 });
  await share.click();
  await share.click();
  there({ open: false, text: 'Otra cosa', edited: Date.now() });
  await expect(field).toHaveValue('Otra cosa', { timeout: 10000 });
  await away();
  await a.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await a.waitForTimeout(2500);
  expect(book.notes[id]).toMatchObject({ text: 'Otra cosa' });
  expect(book.notes[id].open).toBeFalsy();
  // Closed there while it was being corrected here, and opened once more: that is not said of what was written in between.
  there({ open: true });
  await a.waitForTimeout(2500);
  await a.locator('.pin').first().click();
  await expect(share).toHaveAttribute('aria-checked', 'true');
  await field.fill('Lo de en medio');
  there({ open: false });
  await expect(share).toHaveCount(0, { timeout: 10000 });
  there({ open: true });
  await expect(share).toHaveAttribute('aria-checked', 'false', { timeout: 10000 });
  await away();
  await expect.poll(() => book.notes[id], { timeout: 10000 }).toMatchObject({ text: 'Lo de en medio' });
  expect(book.notes[id].open).toBeFalsy();
});

test('un libro añadido, anotado y borrado sin conexión no se pierde', async ({ browser }, info) => {
  const { sync, b, off } = await pair(browser, info);
  off(true);
  await b.goto('./#/');
  await b.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await b.getByRole('button', { name: 'Pegar texto' }).click();
  await b.getByPlaceholder('Título (opcional)').fill('Otro');
  await b.getByRole('textbox', { name: 'Pegar texto' }).fill(story.replaceAll('camino', 'monte'));
  await b.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await jot(b, 2, 'Sin conexión');
  await b.goto('./#/');
  await b.locator('.doc').filter({ hasText: 'Otro' }).getByRole('button', { name: 'Más opciones' }).click();
  await b.getByRole('menuitem', { name: 'Eliminar' }).click();
  await b.getByRole('dialog', { name: /notas/i }).getByRole('button', { name: 'Eliminar' }).click();
  await expect(b.locator('.doc')).toHaveCount(1);
  off(false);
  await b.evaluate(() => location.reload());
  await expect.poll(() => JSON.stringify(sync.books), { timeout: 15000 }).toContain('Sin conexión');
});
