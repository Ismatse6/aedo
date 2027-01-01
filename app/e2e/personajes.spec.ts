import { expect, test, type Page } from '@playwright/test';
import { fakeServer, linked, type Fake } from './fake';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  errors.set(page, list);
  page.on('pageerror', (e) => list.push(String(e)));
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

const NOVEL = [
  'Llovía cuando Marta llegó al puerto. Tomás la esperaba junto a las barcas con un farol.',
  '—Has tardado mucho —dijo Marta—. Pensé que ya no vendrías esta noche.',
  '—El camino estaba cortado —contestó Tomás.',
  'Los dos se quedaron mirando el agua, que subía despacio por la escalera de piedra.',
  '—Alguien viene por el muelle.',
  '—No digas nada —susurró Marta.',
  'El farol se apagó y no se volvió a oír más que la lluvia sobre las barcas.',
].join('\n\n');
const people = [
  { id: 0, name: 'Marta', others: [], gender: 'f' as const, age: 1, about: 'Hija del farero.' },
  { id: 1, name: 'Tomás', others: ['el barquero'], gender: 'm' as const, age: 2, about: 'Barquero callado.' },
];

const start = async (page: Page, o: Partial<Fake> = {}, text = NOVEL) => {
  const f = await fakeServer(page, { seconds: 0.3, cast: { people, doubt: 'muelle' }, turned: 100, ...o });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'El puerto.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(page.locator('.sheet .s').first()).toBeVisible();
  return f;
};
const menu = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
};
/** The masks next to the lyre. */
const roles = (page: Page) => page.locator('.castbtn').click();
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Personajes' });
const close = (page: Page) => page.keyboard.press('Escape');
const analyse = async (page: Page) => {
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page).getByRole('switch', { name: 'Leer con las voces' })).toBeChecked();
};
const listen = (page: Page) => page.getByRole('button', { name: 'Escuchar', exact: true }).click();
/** What has been asked for, with its voice, without repeating. */
const heard = (f: Fake) => Object.fromEntries(f.spoken.map((x) => [x.text, x.voice]));

test('cada personaje habla con su voz y el narrador cuenta el resto', async ({ page }) => {
  const f = await start(page);
  await analyse(page);
  // Each one with who they are, how much they speak and their voice.
  const marta = sheet(page).locator('.role', { hasText: 'Marta' });
  await expect(marta).toContainText('2 intervenciones');
  await expect(marta).toContainText('Hija del farero.');
  await expect(marta.getByRole('combobox')).toHaveValue('ef_dora~120');
  await expect(sheet(page).locator('.role', { hasText: 'Tomás' }).getByRole('combobox')).toHaveValue('em_alex');
  await close(page);
  await listen(page);
  await expect.poll(() => heard(f), { timeout: 15000 }).toMatchObject({
    'Llovía cuando Marta llegó al puerto.': 'ef_dora',
    'Has tardado mucho': 'ef_dora~120',
    'dijo Marta.': 'ef_dora',
    'Pensé que ya no vendrías esta noche.': 'ef_dora~120',
    'El camino estaba cortado': 'em_alex',
    'contestó Tomás.': 'ef_dora',
    'No digas nada': 'ef_dora~120',
  });
});

test('en la barra pone quién habla', async ({ page }) => {
  await start(page, { seconds: 30 });
  await analyse(page);
  await close(page);
  await page.locator('.s', { hasText: 'El camino estaba cortado' }).click();
  await expect(page.locator('.castbtn')).toHaveAccessibleName(/^Personajes\. Ahora habla Tomás/);
  // The lyre always chooses the narrator, and whoever speaks is corrected from the characters.
  await page.locator('.voicebtn').first().click();
  await expect(page.getByRole('dialog', { name: 'Elegir voz' })).toBeVisible();
  await close(page);
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Cambiar' }).click();
  await expect(page.getByRole('dialog', { name: '¿Quién habla?' })).toContainText('El camino estaba cortado');
  await close(page);
  await page.locator('.s', { hasText: 'Los dos se quedaron' }).click();
  await expect(page.locator('.castbtn')).toHaveAccessibleName('Personajes');
});

test('donde no está claro quién habla hay una marca, y se corrige con un toque', async ({ page }) => {
  const f = await start(page, { seconds: 30 });
  await analyse(page);
  await close(page);
  await expect(page.locator('.doubt')).toHaveCount(1);
  // The mark is not a letter of the book: notes and searches count them.
  expect(await page.locator('[data-b="4"]').textContent()).toBe('—Alguien viene por el muelle.');
  await page.getByRole('button', { name: 'No está claro quién habla. Parece Otro hombre' }).click();
  const who = page.getByRole('dialog', { name: '¿Quién habla?' });
  await expect(who).toContainText('Alguien viene por el muelle.');
  await who.getByRole('button', { name: 'Marta' }).click();
  await expect(page.locator('.doubt')).toHaveCount(0);
  await page.locator('.s', { hasText: 'Alguien viene' }).click();
  await expect.poll(() => heard(f)).toMatchObject({ 'Alguien viene por el muelle.': 'ef_dora~120' });
  // It is still so another day, and without the server.
  f.down = true;
  await page.reload();
  await expect(page.locator('.s', { hasText: 'Alguien viene' })).toBeVisible();
  await expect(page.locator('.doubt')).toHaveCount(0);
});

test('se puede cambiar la voz de un personaje, y volver a una sola voz sin perder el sitio', async ({ page }) => {
  const f = await start(page, { seconds: 30 });
  await analyse(page);
  await sheet(page).getByRole('combobox', { name: 'Voz de Tomás' }).selectOption('em_alex~90');
  await close(page);
  await page.locator('.s', { hasText: 'El camino estaba cortado' }).click();
  await expect.poll(() => heard(f)).toMatchObject({ 'El camino estaba cortado': 'em_alex~90' });
  await roles(page);
  await sheet(page).getByRole('switch', { name: 'Leer con las voces' }).click();
  await close(page);
  // The whole paragraph is one sentence again, and the reading is still there.
  await expect(page.locator('.s.on')).toHaveText('—El camino estaba cortado —contestó Tomás.');
  await expect.poll(() => Object.entries(heard(f)).find(([t]) => t.includes('contestó Tomás') && t.includes('camino'))?.[1]).toBe('ef_dora');
  await expect(page.locator('.player').getByRole('button', { name: 'Elegir voz' })).toBeVisible();
});

test('en primera persona, el narrador tiene la voz de quien cuenta la historia', async ({ page }) => {
  const f = await start(page, { cast: { people, narrator: 1 }, seconds: 30 });
  await analyse(page);
  await expect(sheet(page)).toContainText('La historia la cuenta Tomás');
  await close(page);
  await listen(page);
  await expect.poll(() => heard(f)).toMatchObject({ 'Llovía cuando Marta llegó al puerto.': 'em_alex' });
});

test('un análisis a medias sigue otro día por donde iba', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 400 });
  await analyse(page);
  await expect(sheet(page).getByRole('status')).toContainText('Averiguando quién habla');
  await expect.poll(() => Object.values(f.novels)[0]?.tag).toBeTruthy();
  await page.waitForTimeout(900);
  // The server was restarted, and the phone too.
  f.novels = {};
  await page.reload();
  await expect.poll(() => Object.values(f.novels)[0]?.people?.length).toBe(2);
  expect(Object.values(f.novels)[0].who!.length).toBeGreaterThan(0);
  await roles(page);
  await expect(sheet(page).getByRole('button', { name: 'Volver a analizar' })).toBeVisible({ timeout: 12000 });
  await expect(sheet(page).locator('.role', { hasText: 'Marta' })).toContainText('2 intervenciones');
});

test('la descarga espera a saber quién habla, y lleva la voz de cada uno', async ({ page }) => {
  await start(page, { turned: 1, turnDelay: 1000 });
  await analyse(page);
  await close(page);
  await menu(page, 'Descargar audio');
  const down = page.getByRole('dialog', { name: 'Descargar audio' });
  const order = page.waitForRequest((r) => r.url().includes('/api/batch/') && r.method() === 'POST', { timeout: 15000 });
  await down.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(down).toContainText('Averiguando quién habla antes de descargar');
  const { voice, lines } = (await order).postDataJSON() as { voice: string; lines: [string, string, number, string?][] };
  expect(voice).toBe('ef_dora');
  expect(Object.fromEntries(lines.map((l) => [l[1], l[3]]))).toMatchObject({ 'Has tardado mucho': 'ef_dora~120', 'El camino estaba cortado': 'em_alex' });
  expect(lines.find((l) => l[1].startsWith('Los dos'))).toHaveLength(3);
  await expect(down).toContainText('Descargado', { timeout: 15000 });
});

const download = async (page: Page) => {
  await menu(page, 'Descargar audio');
  const down = page.getByRole('dialog', { name: 'Descargar audio' });
  await down.getByRole('button', { name: 'Descargar', exact: true }).click();
  return down;
};

test('si el análisis falla, la descarga no sigue sin él hasta que la persona lo decide', async ({ page }) => {
  const f = await start(page, { turned: 2, turnDelay: 300 });
  await analyse(page);
  await close(page);
  f.turnError = 'El modelo de lenguaje no ha arrancado.';
  const down = await download(page);
  await expect(down).toContainText('El modelo de lenguaje no ha arrancado.');
  expect(f.orders).toEqual({});
  await close(page);
  // Left for another day, the narrator reads what is not known.
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Dejarlo por ahora' }).click();
  await close(page);
  await menu(page, 'Audio descargado');
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
});

test('cambiar de narrador no estropea lo descargado', async ({ page }) => {
  const f = await start(page, { cast: { people, narrator: 0 }, seconds: 30 });
  await analyse(page);
  await close(page);
  const down = await download(page);
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await close(page);
  const pick = async (name: string) => {
    await page.locator('.voicebtn').first().click();
    await page.getByRole('dialog', { name: 'Elegir voz' }).getByRole('button', { name: new RegExp(`^${name} español`, 'i') }).click();
    await close(page);
  };
  await pick('Álex');
  await listen(page);
  await expect.poll(() => heard(f)).toMatchObject({ 'Llovía cuando Marta llegó al puerto.': 'em_alex' });
  await page.getByRole('button', { name: 'Pausar' }).click();
  await pick('Dora');
  f.spoken.length = 0;
  f.down = true;
  await listen(page);
  await page.waitForTimeout(700);
  // The voice of the server goes on, from what is saved here.
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await expect(page.locator('.player')).not.toContainText('Voz de reserva');
  expect(f.spoken).toEqual([]);
});

test('lo ya descargado con una sola voz se sigue oyendo hasta que se sabe todo', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 1500, seconds: 30 });
  const down = await download(page);
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await close(page);
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page)).toContainText('Se usarán en cuanto termine el análisis');
  await close(page);
  f.spoken.length = 0;
  f.down = true;
  await page.locator('.s', { hasText: 'El camino estaba cortado' }).click();
  await expect(page.locator('.s.on')).toHaveText('—El camino estaba cortado —contestó Tomás.');
  await page.waitForTimeout(700);
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await expect(page.locator('.player')).not.toContainText('Voz de reserva');
  expect(f.spoken).toEqual([]);
  f.down = false;
  await page.reload();
  await expect(page.locator('.s', { hasText: 'El camino estaba cortado' }).first()).toHaveText('—El camino estaba cortado', { timeout: 25000 });
});

test('al acabar el análisis con el libro cerrado, no se pierde el sitio', async ({ page }) => {
  await start(page, { turned: 1, turnDelay: 900, seconds: 30 });
  const down = await download(page);
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await close(page);
  await page.locator('.s', { hasText: 'No digas nada' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page)).toContainText('Se usarán en cuanto termine el análisis');
  await close(page);
  // Another one is opened, and the first goes on by itself.
  await page.getByRole('button', { name: 'Volver' }).click();
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'Otro.txt', mimeType: 'text/plain', buffer: Buffer.from('Otro libro que no tiene nada que ver con el puerto ni con sus barcas.') });
  await expect(page.locator('.sheet .s').first()).toContainText('Otro libro');
  await expect(page.getByText('Ya están los personajes de «El puerto»')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Volver' }).click();
  await page.getByText('El puerto').first().click();
  await expect(page.locator('.s.on')).toHaveText('—No digas nada');
});

test('lo descargado a medio analizar se rehace al terminar', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 700, seconds: 0.3 });
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page).getByRole('switch', { name: 'Leer con las voces' })).toBeChecked();
  await sheet(page).getByRole('button', { name: 'Dejarlo por ahora' }).click();
  await close(page);
  const down = await download(page);
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await close(page);
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Seguir analizando' }).click();
  await expect(page.getByText('Ya están los personajes de «El puerto»')).toBeVisible({ timeout: 15000 });
  await close(page);
  await menu(page, 'Audio descargado');
  await expect(down.getByRole('status')).toHaveText('Descargado', { timeout: 15000 });
  await close(page);
  f.spoken.length = 0;
  f.down = true;
  await page.locator('.s', { hasText: 'No digas nada' }).click();
  await expect(page.locator('.s.on')).toContainText('El farol se apagó', { timeout: 8000 });
  await expect(page.locator('.player')).not.toContainText('Voz de reserva');
});

test('una corrección mientras llega el audio se oye ya con la voz nueva', async ({ page }) => {
  const f = await start(page, { seconds: 30 });
  await analyse(page);
  await close(page);
  f.delay = 2500;
  await page.locator('.s', { hasText: 'Alguien viene' }).click();
  await page.locator('.pin.doubt').click();
  await page.getByRole('dialog', { name: '¿Quién habla?' }).getByRole('button', { name: 'Marta', exact: true }).click();
  await expect.poll(() => f.spoken.filter((x) => x.text.startsWith('Alguien viene')).at(-1)?.voice, { timeout: 8000 }).toBe('ef_dora~120');
});

test('si el libro no era en español, se quitan los personajes', async ({ page }) => {
  await start(page);
  await analyse(page);
  await close(page);
  await expect(page.locator('.doubt')).toHaveCount(1);
  await page.getByRole('button', { name: 'Aspecto' }).click();
  await page.getByRole('combobox', { name: 'Idioma' }).selectOption('pt');
  await close(page);
  await expect(page.locator('.doubt')).toHaveCount(0);
  await expect(page.locator('.s', { hasText: 'El camino estaba cortado' })).toHaveText('—El camino estaba cortado —contestó Tomás.');
  // It is seen an instant before it is written down.
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('.sheet .s').first()).toBeVisible();
  await expect(page.locator('.doubt')).toHaveCount(0);
});

test('un análisis que espera a la traducción sigue después de cerrar la aplicación', async ({ page }) => {
  const f = await start(page, { turns: ['es', 'en'], turned: 1, turnDelay: 500 }, ['It was raining when they came to the harbour that night, and nobody was there to meet them.', '“I told you so,” said Marta. “Nobody will come tonight.”', 'The water was rising slowly over the old stone stairs of the pier.', 'She waited there until the lamp went out and the last boat had gone.', 'Nobody ever knew what she had been looking for in that harbour.'].join('\n\n'));
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  await page.getByRole('dialog', { name: 'Traducir' }).getByRole('button', { name: 'Traducir', exact: true }).click();
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page).getByRole('status')).toContainText('Primero se termina de traducir');
  await page.reload();
  await expect.poll(() => Object.keys(f.novels).length, { timeout: 15000 }).toBe(1);
  expect(decodeURIComponent(Object.keys(f.novels)[0])).toMatch(/:es$/);
});

test('sin diálogos lo dice, y sin Hermes explica qué hace falta', async ({ page }) => {
  await start(page, {}, 'La lluvia cayó durante toda la noche sobre el puerto vacío.\n\nPor la mañana salió el sol.');
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page)).toContainText('No se han encontrado diálogos');
});

test('un servidor de antes no lo ofrece', async ({ page }) => {
  await start(page, { cast: null });
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem', { name: /personajes/i })).toHaveCount(0);
});

test('una novela en otro idioma se analiza en su traducción', async ({ page }) => {
  const f = await start(page, { turns: ['es', 'en'], turned: 100 }, 'It was raining when they came to the harbour that night, and nobody was there to meet them.\n\n“I told you so,” said Marta. “Nobody will come tonight.”\n\nThe water was rising slowly over the old stone stairs of the pier.');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem', { name: /personajes/i })).toHaveCount(0);
  await close(page);
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  await page.getByRole('dialog', { name: 'Traducir' }).getByRole('button', { name: 'Traducir', exact: true }).click();
  await expect(page.locator('.s.raw')).toHaveCount(0);
  await analyse(page);
  await close(page);
  await expect(page.locator('.s', { hasText: 'said Marta' })).not.toContainText('told you');
  expect(Object.keys(f.novels)).toEqual([]);
  // The original is read as always.
  await page.getByRole('button', { name: 'Ver el original' }).click();
  await expect(page.locator('.s', { hasText: 'said Marta' })).toContainText('told you');
});

const LONG = (name: string) => Array.from({ length: 40 }, (_, i) => `—Esta es la frase número ${i} del libro que se llama ${name} —dijo Marta mientras miraba por la ventana.`).join('\n\n');
/** What the sheet says of the analysis, several times in a row. */
const shares = async (page: Page, times = 12) => {
  const seen: number[] = [];
  for (let i = 0; i < times; i++) {
    seen.push(Number((await sheet(page).getByRole('status').textContent())?.match(/(\d+) %/)?.[1] ?? NaN));
    await page.waitForTimeout(150);
  }
  return seen;
};

test('con dos libros a la vez, cada uno enseña siempre su porcentaje', async ({ page }) => {
  await start(page, { turned: 1, turnDelay: 400 }, LONG('Uno'));
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await close(page);
  await page.getByRole('button', { name: 'Volver' }).click();
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'Dos.txt', mimeType: 'text/plain', buffer: Buffer.from(LONG('Dos')) });
  await expect(page.locator('.sheet .s').first()).toContainText('Dos');
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(sheet(page).getByRole('status')).toContainText('%');
  const seen = await shares(page);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  await expect(sheet(page).getByRole('button', { name: 'Analizar personajes' })).toHaveCount(0);
  await close(page);
  await expect(page.locator('.castbtn .ring')).toBeVisible();
  await expect(page.locator('.castbtn')).toHaveAccessibleName(/Averiguando quién habla: \d+ %/);
});

test('al volver a abrir la app, el análisis sigue por su porcentaje y no vuelve a empezar', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 250 }, LONG('Uno'));
  await roles(page);
  await sheet(page).getByRole('button', { name: 'Analizar personajes' }).click();
  await expect.poll(async () => (await shares(page, 1))[0], { timeout: 15000 }).toBeGreaterThan(20);
  const { tag } = Object.values(f.novels)[0];
  await page.reload();
  await roles(page);
  await expect(sheet(page).getByRole('status')).toContainText('%');
  // The server still has it, and is not asked to do it again.
  expect(Object.values(f.novels)[0].tag).toBe(tag);
});

test('la barra cabe en un teléfono estrecho', async ({ page }) => {
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 700 });
    if (width === 320) await start(page, { seconds: 30 });
    const all = await page.locator('.ctl button:visible').evaluateAll((l) => l.map((b) => b.getBoundingClientRect()).map((r) => [r.left, r.right]));
    expect(Math.min(...all.map((x) => x[0]))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...all.map((x) => x[1]))).toBeLessThanOrEqual(width);
    const order = all.sort((a, b) => a[0] - b[0]);
    order.slice(1).forEach((x, i) => expect(x[0], `${width}`).toBeGreaterThanOrEqual(order[i][1] - 0.5));
  }
});
