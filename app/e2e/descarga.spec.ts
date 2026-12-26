import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked, type Fake } from './fake';

const NAMES = ['La partida', 'El mar', 'La isla', 'El regreso'];
/** A book of four chapters and about an hour and a half, with every sentence different. */
async function book(length: number): Promise<Buffer> {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  const ids = NAMES.map((_, i) => `c${i}`);
  z.file('c.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>El viaje</dc:title><dc:creator>Nadie</dc:creator><dc:language>es</dc:language></metadata><manifest>${ids.map((c) => `<item id="${c}" href="${c}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${ids.map((c) => `<itemref idref="${c}"/>`).join('')}</spine></package>`);
  NAMES.forEach((n, i) =>
    z.file(`c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><h1>${n}</h1>${Array.from({ length }, (_, k) => `<p>En la jornada ${k + 1} de ${n} el viento soplaba con fuerza entre los árboles y nadie dijo una palabra hasta la noche.</p>`).join('')}</body></html>`),
  );
  return z.generateAsync({ type: 'nodebuffer' });
}

const open = async (page: Page, length: number) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'viaje.epub', mimeType: 'application/epub+zip', buffer: await book(length) });
  await expect(page.locator('.sheet').first()).toBeVisible();
};
const sheet = async (page: Page) => {
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: /Descargar audio|Audio descargado/ }).click();
  return page.getByRole('dialog', { name: 'Descargar audio' });
};
const start = async (page: Page, o: Partial<Fake> = {}, length = 170) => {
  const f = await fakeServer(page, { seconds: 0.1, bundle: 200, ...o });
  await linked(page);
  await open(page, length);
  return f;
};
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((ok) => {
        const r = indexedDB.open('aedo');
        r.onsuccess = () => {
          const q = r.result.transaction('audio').objectStore('audio').index('use').count(IDBKeyRange.bound([1], [2]));
          q.onsuccess = () => { r.result.close(); ok(q.result); };
        };
      }),
  );

test('descarga unos capítulos y se oyen con el servidor apagado', async ({ page }) => {
  const f = await start(page);
  const d = await sheet(page);
  await d.getByRole('radio', { name: 'Capítulos' }).click();
  await d.getByRole('checkbox', { name: /La partida/ }).check();
  await d.getByRole('checkbox', { name: /La isla/ }).check();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado');
  expect(await kept(page)).toBe(342);
  // Those two are here, and the server no longer has anything.
  await expect(d.getByRole('checkbox', { name: /La isla/ })).toBeDisabled();
  await expect(d.getByRole('checkbox', { name: /El mar/ })).toBeEnabled();
  expect(Object.keys(f.orders)).toEqual([]);
  f.down = true;
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.locator('.s.on')).toContainText('En la jornada 3 de La partida', { timeout: 9000 });
  expect(f.spoken.length).toBeLessThan(4);
});

test('descarga las horas elegidas desde donde se va leyendo', async ({ page }) => {
  await start(page);
  const d = await sheet(page);
  await expect(d.getByRole('radio', { name: 'Horas' })).toHaveAttribute('aria-checked', 'true');
  const much = d.getByRole('slider', { name: 'Cuánto' });
  await much.focus();
  await much.press('Home');
  await expect(much).toHaveAttribute('aria-valuetext', '30 min');
  await expect(d.getByText('Desde donde vas hasta «El mar»')).toBeVisible();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado');
  const n = await kept(page);
  expect(n).toBeGreaterThan(200);
  expect(n).toBeLessThan(330);
  await d.getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: 'Volver' }).click();
  await expect(page.locator('.doc .here')).toBeVisible();
});

test('sigue donde iba después de cerrar la aplicación, y espera si el servidor no responde', async ({ page }) => {
  const f = await start(page, { delay: 150, bundle: 40 });
  const d = await sheet(page);
  await d.getByRole('radio', { name: 'Todo' }).click();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText(/^Descargando: [1-9]/);
  f.down = true;
  await expect(d.getByRole('status')).toHaveText(/^Esperando al servidor/);
  const before = await kept(page);
  expect(before).toBeGreaterThan(0);
  // The server was restarted meanwhile: it no longer knows what it was asked for.
  f.orders = {};
  f.bundle = 300;
  f.down = false;
  await page.reload();
  await page.getByRole('button', { name: 'Volver' }).click();
  await expect(page.locator('.doc .here')).toBeVisible({ timeout: 15000 });
  expect(await kept(page)).toBe(684);
});

test('parar guarda lo que ya había, y borrar la descarga libera todo', async ({ page }) => {
  const f = await start(page, { delay: 200, bundle: 60 });
  const d = await sheet(page);
  await d.getByRole('radio', { name: 'Todo' }).click();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText(/^Descargando: [1-9]/);
  await d.getByRole('button', { name: 'Parar aquí' }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado');
  await expect.poll(() => Object.keys(f.orders).length).toBe(0);
  const n = await kept(page);
  await page.waitForTimeout(700);
  expect(await kept(page)).toBe(n);
  expect(n).toBeGreaterThan(0);
  await d.getByRole('button', { name: 'Borrar la descarga' }).click();
  await expect(d.getByRole('status')).toBeHidden();
  await expect.poll(() => kept(page)).toBe(0);
});

test('con un servidor antiguo pide frase a frase y avisa', async ({ page }) => {
  const f = await start(page, { batch: false }, 30);
  const d = await sheet(page);
  await expect(d.getByText('Tu servidor es de una versión anterior', { exact: false })).toBeVisible();
  await d.getByRole('radio', { name: 'Capítulos' }).click();
  await d.getByRole('checkbox', { name: /El regreso/ }).check();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado', { timeout: 20000 });
  expect(await kept(page)).toBe(31);
  expect(f.spoken.length).toBeGreaterThanOrEqual(31);
});

test('una voz que falla mucho detiene la descarga y lo dice', async ({ page }) => {
  await start(page, { mute: 'viento' });
  const d = await sheet(page);
  await d.getByRole('radio', { name: 'Todo' }).click();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descarga detenida');
  await expect(d.getByText(/La voz no ha podido leer \d+ frases/)).toBeVisible();
  await expect(d.getByRole('button', { name: 'Reintentar' })).toBeVisible();
});

test('los ajustes enseñan lo que ocupa cada descarga', async ({ page }) => {
  await start(page);
  const d = await sheet(page);
  await d.getByRole('radio', { name: 'Capítulos' }).click();
  await d.getByRole('checkbox', { name: /El mar/ }).check();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado');
  await page.goto('./#/settings/storage');
  await page.locator('.downs').getByRole('button', { name: /El viaje/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Borrar la descarga' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar' }).click();
  await expect(page.locator('.downs')).toBeHidden();
});
