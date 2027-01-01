import { expect, test, type Page } from '@playwright/test';
import { fakeServer, linked } from './fake';

/** From what second each sentence starts to sound. */
const listen = (page: Page) =>
  page.addInitScript(() => {
    const log: [string, number][] = ((window as unknown as { log: [string, number][] }).log = []);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith('blob:')) log.push([document.querySelector('.s.on')?.textContent?.trim() ?? '', this.currentTime]);
      return play.call(this);
    };
  });
const last = (page: Page) => page.evaluate(() => (window as unknown as { log: [string, number][] }).log.at(-1)!);
const times = (page: Page) => page.evaluate(() => (window as unknown as { log: unknown[] }).log.length);

const TEXT = ['Uno es la primera frase de este párrafo tan corto. Dos es la segunda frase de este mismo párrafo.', 'Tres abre el segundo párrafo con una frase algo larga. Cuatro lo cierra con otra frase igual de larga.'].join('\n\n');
const book = async (page: Page) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill('Prueba');
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(TEXT);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
const prefer = (page: Page, o: object) => page.evaluate((o) => localStorage.setItem('aedo.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('aedo.settings')!), ...o })), o);
/** Listens to a sentence for a while, and stops. */
const hear = async (page: Page, n: number, ms: number) => {
  const before = await times(page);
  await page.locator('.s').nth(n).click();
  await expect.poll(() => times(page)).toBe(before + 1);
  await page.waitForTimeout(ms);
  await page.getByRole('button', { name: 'Pausar' }).click();
};
const goOn = async (page: Page) => {
  const before = await times(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => times(page)).toBe(before + 1);
  return last(page);
};

test.beforeEach(async ({ page }) => {
  await listen(page);
  await fakeServer(page, { seconds: 6 });
  await linked(page);
});

test('tras una pausa retrocede los segundos elegidos, también a la frase anterior', async ({ page }) => {
  await book(page);
  await prefer(page, { backSeconds: 1 });
  await page.reload();
  // Within the sentence.
  await hear(page, 1, 2500);
  let [s, at] = await goOn(page);
  expect(s).toContain('Dos es');
  expect(at).toBeGreaterThan(0.8);
  expect(at).toBeLessThan(3);
  await page.getByRole('button', { name: 'Pausar' }).click();
  // It had just begun: the end of the previous one is heard again, and then it goes on by itself.
  await prefer(page, { backSeconds: 3 });
  await page.reload();
  await hear(page, 0, 300);
  [s, at] = await goOn(page);
  expect(s).toContain('Uno es');
  expect(at).toBe(0);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await hear(page, 1, 700);
  [s, at] = await goOn(page);
  expect(s).toContain('Uno es');
  expect(at).toBeGreaterThan(3);
  expect(at).toBeLessThan(6);
  await expect(page.locator('.s.on')).toContainText('Dos es', { timeout: 6000 });
});

test('puede seguir en el punto exacto, aunque se cierre la app', async ({ page }) => {
  await book(page);
  await prefer(page, { onResume: 'exact' });
  await page.reload();
  await hear(page, 1, 2000);
  let [s, at] = await goOn(page);
  expect(s).toContain('Dos es');
  expect(at).toBeGreaterThan(1.5);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('.s.on')).toContainText('Dos es');
  [s, at] = await goOn(page);
  expect(s).toContain('Dos es');
  expect(at).toBeGreaterThan(1.5);
});

test('puede repetir la frase o el párrafo', async ({ page }) => {
  await book(page);
  await prefer(page, { onResume: 'sentence' });
  await page.reload();
  await hear(page, 3, 1500);
  expect(await goOn(page)).toEqual([expect.stringContaining('Cuatro lo'), 0]);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await prefer(page, { onResume: 'block' });
  await page.reload();
  await hear(page, 3, 1500);
  expect(await goOn(page)).toEqual([expect.stringContaining('Tres abre'), 0]);
  // A sentence that is tapped is heard from its beginning.
  const before = await times(page);
  await page.locator('.s').nth(3).click();
  await expect.poll(() => times(page)).toBe(before + 1);
  expect(await last(page)).toEqual([expect.stringContaining('Cuatro lo'), 0]);
});

test('el ajuste está en Lectura, con sus segundos', async ({ page }) => {
  await page.goto('./#/settings/reading');
  const how = page.getByLabel('Al reanudar');
  await expect(how).toHaveValue('back');
  const secs = page.getByRole('slider', { name: 'Cuánto retrocede' });
  await expect(secs).toHaveValue('5');
  await secs.fill('12');
  await expect(page.getByText('12 s')).toBeVisible();
  await how.selectOption({ label: 'Repetir la frase' });
  await expect(secs).toBeHidden();
  await page.reload();
  await expect(how).toHaveValue('sentence');
});

test('volver al principio deja el libro abierto en su primera frase', async ({ page }) => {
  await book(page);
  await hear(page, 3, 300);
  await page.locator('.bar').getByRole('button', { name: 'Más' }).click();
  await page.getByRole('menuitem', { name: 'Volver al principio' }).click();
  await expect(page.locator('.s.on')).toContainText('Uno es');
  await expect(page.getByRole('button', { name: 'Escuchar', exact: true })).toBeVisible();
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.locator('.s.on')).toContainText('Uno es');
  expect(await goOn(page)).toEqual([expect.stringContaining('Uno es'), 0]);
  // And while it is playing.
  await page.locator('.s').nth(2).click();
  await expect(page.locator('.s.on')).toContainText('Tres abre');
  await page.waitForTimeout(800);
  await page.locator('.bar').getByRole('button', { name: 'Más' }).click();
  await page.getByRole('menuitem', { name: 'Volver al principio' }).click();
  await expect(page.locator('.s.on')).toContainText('Uno es');
  await expect(page.getByRole('button', { name: 'Escuchar', exact: true })).toBeVisible();
});

test('pausar antes de que suene no pierde el punto', async ({ page }) => {
  await book(page);
  await prefer(page, { onResume: 'exact' });
  await page.reload();
  await hear(page, 1, 2000);
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('.s.on')).toContainText('Dos es');
  await page.evaluate(async () => {
    const press = () => document.querySelector<HTMLElement>('[aria-label="Escuchar"], [aria-label="Pausar"]')!.click();
    press();
    await new Promise((r) => setTimeout(r));
    press();
  });
  await expect(page.getByRole('button', { name: 'Escuchar', exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await page.reload();
  const [s, at] = await goOn(page);
  expect(s).toContain('Dos es');
  expect(at).toBeGreaterThan(1.5);
});

test('si la frase se salta, la siguiente empieza por el principio', async ({ page }) => {
  await book(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill('Uno abre este texto con una frase cualquiera.\n\n(Dos es un paréntesis que ocupa el párrafo entero.)\n\nTres lo cierra con otra frase cualquiera.');
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
  await prefer(page, { onResume: 'exact', skipParens: false });
  await page.reload();
  await hear(page, 1, 2000);
  await prefer(page, { skipParens: true });
  await page.reload();
  await expect(page.locator('.s.on')).toContainText('Dos es');
  expect(await goOn(page)).toEqual([expect.stringContaining('Tres lo'), 0]);
});

test('sin el servidor no retrocede a lo que no está descargado', async ({ page }) => {
  await book(page);
  await prefer(page, { standIn: false });
  await page.reload();
  await hear(page, 2, 500);
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('.s.on')).toContainText('Tres abre');
  // The sentence before it has never been heard.
  await page.route(/\/api\//, (r) => r.abort());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(500);
  const [s] = await goOn(page);
  expect(s).toContain('Tres abre');
});
