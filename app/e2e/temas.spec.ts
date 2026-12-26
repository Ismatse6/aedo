import { expect, test, type Page } from '@playwright/test';

const bg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('un tema lo cambia todo, con sus cinco tonos, y ya está puesto al abrir', async ({ page }) => {
  await page.goto('./#/settings/look');
  await page.getByRole('radio', { name: 'Gruvbox' }).click();
  await expect.poll(() => bg(page)).toBe('rgb(251, 241, 199)');
  await page.getByRole('radio', { name: 'Oscuro' }).click();
  await expect.poll(() => bg(page)).toBe('rgb(40, 40, 40)');
  await page.getByRole('radio', { name: 'Noche' }).click();
  await expect.poll(() => bg(page)).toBe('rgb(0, 0, 0)');
  // Before the app starts, so that it does not open in the colours of another one.
  await page.route('**/assets/*.js', (r) => r.abort());
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--wine'))).toMatch(/^#/);
  await page.unroute('**/assets/*.js');
  await page.reload();
  await page.getByRole('radio', { name: 'Aedo' }).click();
  await page.getByRole('radio', { name: 'Claro' }).click();
  await expect.poll(() => bg(page)).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.documentElement.style.length)).toBe(0);
});

test('se puede traer uno de Omarchy, y uno que no lo es se dice', async ({ page }) => {
  await page.route('https://raw.githubusercontent.com/**', (r) => r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, body: r.request().url().endsWith('/ana/omarchy-mar-theme/HEAD/colors.toml') ? 'accent = "#e0433a"\nbackground = "#0e0f11"\nforeground = "#e4e6e8"\n' : 'nada' }));
  await page.goto('./#/settings/look');
  await page.getByRole('button', { name: 'Añadir', exact: true }).click();
  await page.getByRole('radio', { name: 'Traer' }).click();
  const box = page.getByRole('textbox', { name: 'Traer' });
  await box.fill('https://github.com/ana/otra-cosa');
  await page.getByRole('button', { name: 'Traer el tema' }).click();
  await expect(page.getByRole('alert')).toContainText('no hay ningún tema');
  await box.fill('https://github.com/ana/omarchy-mar-theme');
  await page.getByRole('button', { name: 'Traer el tema' }).click();
  // It only has a night, so the night comes with it.
  await expect(page.getByRole('radio', { name: 'Mar' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Oscuro' })).toBeChecked();
  await expect.poll(() => bg(page)).toBe('rgb(14, 15, 17)');
});

test('se hace uno propio, se cambia y se borra', async ({ page }) => {
  await page.goto('./#/settings/look');
  await page.getByRole('button', { name: 'Añadir', exact: true }).click();
  await page.getByLabel('Nombre del tema').fill('Menta');
  await page.getByLabel('Fondo').fill('#e8fff4');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('radio', { name: 'Menta' })).toBeChecked();
  await expect.poll(() => bg(page)).toBe('rgb(232, 255, 244)');
  await page.getByRole('button', { name: 'Editar' }).click();
  await page.getByLabel('Fondo').fill('#ddffee');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect.poll(() => bg(page)).toBe('rgb(221, 255, 238)');
  await page.getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.getByRole('radio', { name: 'Aedo' })).toBeChecked();
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.getByRole('radio', { name: 'Menta' })).toBeChecked();
});

test('dentro de un libro, los temas y lo demás del aspecto se ven enteros', async ({ page }) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Probar con un texto de ejemplo' }).click();
  await page.getByRole('button', { name: 'Aspecto' }).click();
  await expect(page.getByRole('radio', { name: 'Aedo' })).toBeInViewport({ ratio: 1 });
  const cut = await page.locator('dialog .body').evaluate((b) => [...b.children].filter((e) => e.scrollHeight > e.clientHeight + 1).map((e) => e.className));
  expect(cut).toEqual([]);
  await page.getByRole('radio', { name: 'Egeo' }).click();
  await expect(page.getByRole('radio', { name: 'Egeo' })).toBeChecked();
});
