import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// La portada y la guía las escriben scripts/home.mjs y scripts/guide.mjs, que `npm run e2e` ejecuta antes.

const root = resolve(import.meta.dirname, '../..');
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.json': 'application/json' };

for (const path of ['', 'es/', 'guide/', 'es/guia/']) {
  test(`la web pública cabe en cualquier pantalla: /${path}`, async ({ page }) => {
    await page.route('http://web.test/**', async (route) => {
      const file = new URL(route.request().url()).pathname.replace(/\/$/, '/index.html');
      const body = await readFile(`${root}/site/public${file}`).catch(() => null);
      await route.fulfill(body ? { body, contentType: types[extname(file)] } : { status: 404 });
    });
    await page.goto(`http://web.test/${path}`);
    await expect(page.locator('h1')).toBeVisible();
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} px`).toBe(0);
    }
  });
}

const visit = async (page: Page, path: string) => {
  await page.route('http://web.test/**', async (route) => {
    const file = new URL(route.request().url()).pathname.replace(/\/$/, '/index.html');
    const body = await readFile(`${root}/site/public${file}`).catch(() => null);
    // Para saltar a una palabra, el audio se pide por partes.
    const from = Number(/bytes=(\d+)/.exec(route.request().headers().range ?? '')?.[1] ?? 0);
    const part = file.endsWith('.mp3') && body && { status: 206, headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` }, body: body.subarray(from), contentType: 'audio/mpeg' };
    await route.fulfill(part || (body ? { body, contentType: types[extname(file)] } : { status: 404 }));
  });
  await page.goto(`http://web.test/${path}`);
};

for (const [path, lang] of [['', 'en'], ['es/', 'es']]) {
  test(`el narrador tiene grabado lo que dice la hoja: /${path}`, async ({ page }) => {
    await visit(page, path);
    const marks = JSON.parse(await readFile(`${root}/site/public/voces/${lang}/page.json`, 'utf8')) as Record<string, { at: number[] }>;
    const words = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-say]')].map((e) => [e.dataset.say, e.querySelectorAll('.w').length])));
    expect(Object.fromEntries(Object.entries(marks).map(([k, m]) => [k, m.at.length]))).toEqual(words);
  });
}

test('tirar de la cuerda hace leer a un narrador, y la línea dibuja el resto', async ({ page, browserName }) => {
  await visit(page, 'es/');
  const line = page.locator('#line path');
  await expect(line.first()).toHaveAttribute('d', /^M0\.0 /);
  const box = (await page.locator('#cord').boundingBox())!;
  const x = box.x + box.width * 0.55;
  await page.mouse.move(x, box.y + 74);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 130, { steps: 3 });
  await expect(page.locator('#tip')).toHaveText('Alceo, español');
  await page.mouse.up();
  if (browserName === 'chromium') {
    await expect(page.locator('#ride tspan.now')).toHaveCount(1);
    await expect(page.locator('#verse')).toContainText('Alceo, español: Háblame, Musa');
    // El mismo narrador otra vez, ahora con el teclado, lo para.
    await page.getByRole('button', { name: /^Alceo/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tip')).toHaveText('Tira de la cuerda');
  }
  // Al llegar abajo, la línea está entera y el fondo ha cambiado.
  await page.locator('.end').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => line.evaluateAll((l) => l.every((p) => (p as SVGPathElement).style.strokeDasharray === 'none')), { timeout: 12000 }).toBe(true);
  await expect(page.locator('body')).toHaveAttribute('data-ground', 'wine');
});

test('la portada limpia la hoja y filtra la balda', async ({ page }) => {
  await visit(page, 'es/');
  await page.locator('#sheet').scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Quitar lo que sobra' }).or(page.getByRole('button', { name: 'Verla como se imprimió' })).scrollIntoViewIfNeeded();
  await expect(page.locator('#sheet')).toHaveClass(/gone/, { timeout: 9000 });
  await page.getByRole('button', { name: 'Verla como se imprimió' }).click();
  await expect(page.locator('#sheet .note')).toHaveCSS('opacity', '1');
  await page.getByRole('button', { name: 'Terror' }).click();
  await expect(page.locator('#count')).toHaveText('4 libros');
  await page.getByRole('button', { name: 'Terror' }).click();
  await expect(page.locator('#shelf li.off')).toHaveCount(0);
});

test('la hoja se lee en voz alta, palabra a palabra', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'los demás navegadores de prueba no traen MP3');
  await visit(page, '');
  await page.getByRole('button', { name: 'Hear the page' }).click();
  await expect(page.locator('#sheet .w.now')).toHaveCount(1);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#sheet .w.now')).toHaveCount(0);
});
