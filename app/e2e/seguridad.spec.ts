import { expect, test } from '@playwright/test';
import { fakeServer, linked } from './fake';

const text = async (page: import('@playwright/test').Page) => {
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Pega o escribe aquí lo que quieras escuchar').fill('El faro de la isla llevaba apagado muchos años. Nadie subía ya hasta la linterna.');
  await page.getByRole('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
};

test('la clave del dispositivo no viaja en ninguna petición', async ({ page }) => {
  const f = await fakeServer(page);
  await linked(page);
  await page.goto('./');
  await text(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.length).toBeGreaterThan(0);
  expect(f.heard.join()).toContain('Aedo ');
  expect(f.heard.join()).not.toContain('Bearer');
});

test('no se fía de otro ordenador que dice ser el servidor', async ({ page }) => {
  const f = await fakeServer(page, { stranger: true, addresses: ['https://malo.example'] });
  await linked(page);
  await page.goto('./#/settings/engines');
  await expect(page.getByText('En esa dirección no hay un servidor Aedo.')).toBeVisible();
  expect(f.heard.join()).not.toContain('Bearer');
  expect(await page.evaluate(() => localStorage.getItem('aedo.settings'))).not.toContain('malo.example');
});

test('avisa al administrador de un dispositivo nuevo y deja quitarlo', async ({ page }) => {
  const now = Date.now() / 1000;
  const f = await fakeServer(page, {
    arrivals: [{ id: 'd2', name: 'Android · Chrome', by: 'iPhone · Safari', created: now }, { id: 'd3', name: 'iPad', by: '', created: now }],
    devices: ['d1', 'd2', 'd3'].map((id) => ({ id, name: id, created: now, seen: now, me: id === 'd1' })),
  });
  await linked(page);
  await page.goto('./');
  const sheet = page.getByRole('dialog', { name: 'Se ha enlazado un dispositivo' });
  await expect(sheet.getByText('Lo invitó «iPhone · Safari»')).toBeVisible();
  await sheet.getByRole('button', { name: 'Quitarlo' }).click();
  await expect(sheet.getByText('iPad')).toBeVisible();
  await sheet.getByRole('button', { name: 'Lo conozco' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => f.devices.map((d) => d.id)).toEqual(['d1', 'd3']);
});

test('dice que hay una versión nueva del servidor y cómo instalarla', async ({ page }) => {
  await fakeServer(page, { update: '9.9.9' });
  await linked(page);
  await page.goto('./#/settings');
  await page.getByRole('link', { name: /Conexión y dispositivos/ }).click();
  await expect(page.getByText('Hay una versión nueva del servidor, la 9.9.9')).toBeVisible();
  await expect(page.getByText('aedo-server update')).toBeVisible();
});

test('la página no ejecuta programas de fuera', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('navigation').first()).toBeAttached();
  const ran = await page.evaluate(async () => {
    const w = window as unknown as { hacked?: boolean };
    const s = document.createElement('script');
    s.textContent = 'window.hacked = true';
    document.body.append(s);
    const i = document.createElement('div');
    i.innerHTML = '<img src="data:x" onerror="window.hacked = true">';
    document.body.append(i);
    await new Promise((r) => setTimeout(r, 300));
    return !!w.hacked;
  });
  expect(ran).toBe(false);
});
