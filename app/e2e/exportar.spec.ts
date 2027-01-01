import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked } from './fake';

const NAMES = ['La partida', 'El mar 😀', 'El regreso'];
const LENGTH = Number(process.env.SENTENCES ?? 6);
if (LENGTH > 20) test.setTimeout(300000);
const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
async function book(): Promise<Buffer> {
  const z = new JSZip();
  z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>');
  z.file('c.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>El viaje</dc:title><dc:creator>Nadie</dc:creator><dc:language>es</dc:language><meta name="cover" content="p"/></metadata><manifest><item id="p" href="p.png" media-type="image/png" properties="cover-image"/>${NAMES.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${NAMES.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`);
  z.file('p.png', cover);
  NAMES.forEach((n, i) => z.file(`c${i}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><h1>${n}</h1>${Array.from({ length: LENGTH }, (_, k) => `<p>En la jornada ${k + 1} de ${n} el viento soplaba con fuerza entre los árboles y nadie dijo una palabra hasta la noche.</p>`).join('')}</body></html>`));
  return z.generateAsync({ type: 'nodebuffer' });
}
const start = async (page: Page) => {
  const sound = await readFile(new URL('../../site/public/voces/anselmo.mp3', import.meta.url));
  await fakeServer(page, { bundle: 50, sound });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'viaje.epub', mimeType: 'application/epub+zip', buffer: await book() });
  await expect(page.locator('.sheet').first()).toBeVisible();
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: /Descargar audio/ }).click();
  const d = page.getByRole('dialog', { name: 'Descargar audio' });
  await d.getByRole('radio', { name: 'Todo' }).click();
  await d.getByRole('button', { name: 'Descargar', exact: true }).click();
  await expect(d.getByRole('status')).toHaveText('Descargado', { timeout: 60000 });
  await d.getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('button', { name: 'Más opciones' }).first().click();
  await page.getByRole('menuitem', { name: 'Exportar el audio' }).click();
  return page.getByRole('dialog', { name: 'Exportar el audio' });
};
interface Probe { streams: { codec_name: string; codec_type: string; disposition: { attached_pic: number } }[]; chapters: { start_time: string; end_time: string; tags: { title: string } }[]; format: { duration: string; tags: Record<string, string> } }
const probe = (path: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', path], { encoding: 'utf8' })) as Probe;
const has = (() => {
  try {
    return !!execFileSync('ffprobe', ['-version']);
  } catch {
    return false;
  }
})();

for (const format of ['M4B', 'MP3'])
  test(`el audio sale en ${format}, con sus capítulos`, async ({ page, browserName }, info) => {
    test.skip(browserName !== 'chromium' || !has, 'los demás navegadores de prueba no traen MP3');
    const d = await start(page);
    await d.getByRole('radio', { name: format }).click();
    const since = Date.now();
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), d.getByRole('button', { name: 'Exportar', exact: true }).click()]);
    info.annotations.push({ type: 'ms', description: String(Date.now() - since) });
    if (process.env.KEEP) console.log(format, Date.now() - since, 'ms');
    expect(file.suggestedFilename()).toBe(`El viaje.${format.toLowerCase()}`);
    await expect(page.getByText(`${format} exportado`)).toBeVisible();
    await expect(d).toHaveCount(0);
    const path = info.outputPath(file.suggestedFilename());
    await file.saveAs(path);
    if (process.env.KEEP) await file.saveAs(`${process.env.KEEP}/viaje-${info.project.name}.${format.toLowerCase()}`);
    const p = probe(path);
    const audio = p.streams.find((s) => s.codec_type === 'audio')!;
    expect(audio.codec_name).toBe(format === 'M4B' ? 'aac' : 'mp3');
    expect(p.chapters.map((c) => c.tags.title)).toEqual(NAMES);
    expect([p.format.tags.title, p.format.tags.artist]).toEqual(['El viaje', 'Nadie']);
    const seconds = Number(p.format.duration);
    // Nine seconds for each sentence, and the same number in each chapter.
    expect(Math.abs(seconds - 3 * (LENGTH + 1) * 9)).toBeLessThan(seconds * 0.02);
    expect(Math.abs(Number(p.chapters[1].start_time) - seconds / 3)).toBeLessThan(0.1);
    if (format === 'M4B') expect(p.streams.some((s) => s.disposition.attached_pic)).toBe(true);
    // Nothing in it makes a player complain.
    expect(execFileSync('ffmpeg', ['-v', 'warning', '-i', path, '-map', '0:a', '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).toBe('');
  });

test('exportar se puede cancelar', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'los demás navegadores de prueba no traen MP3');
  const d = await start(page);
  let came = false;
  page.on('download', () => (came = true));
  await d.getByRole('button', { name: 'Exportar', exact: true }).click();
  await d.getByRole('button', { name: 'Cancelar' }).click({ timeout: 3000 });
  await expect(d.getByRole('button', { name: 'Exportar', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  expect(came).toBe(false);
});

// What the app keeps for when there is no connection would answer before the test does.
test.describe('sin lo que la app guarda', () => {
  test.use({ serviceWorkers: 'block' });
  test('cancelar para el trabajo de verdad, y la primera vez sin conexión se explica', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'los demás navegadores de prueba no traen MP3');
    // What the encoders are working on.
    await page.addInitScript(() => {
      const w = window as unknown as { alive: number };
      w.alive = 0;
      const Real = window.Worker;
      window.Worker = class extends Real {
        constructor(...a: ConstructorParameters<typeof Worker>) {
          super(...a);
          w.alive++;
        }
        terminate() {
          w.alive--;
          super.terminate();
        }
      };
    });
    const online = (on: boolean) => page.evaluate((v) => void Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v }), on);
    await page.route('**/assets/m4b-*', (r) => r.abort());
    const d = await start(page);
    const go = d.getByRole('button', { name: 'Exportar', exact: true });
    await online(false);
    await go.click();
    await expect(page.getByText('La primera vez que exportas en M4B hace falta conexión')).toBeVisible();
    await online(true);
    await page.unroute('**/assets/m4b-*');
    const before = await page.evaluate(() => (window as unknown as { alive: number }).alive);
    await go.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { alive: number }).alive), { intervals: [5] }).toBeGreaterThan(before);
    await d.getByRole('button', { name: 'Cancelar' }).click({ timeout: 3000 });
    await expect(go).toBeVisible({ timeout: 2000 });
    expect(await page.evaluate(() => (window as unknown as { alive: number }).alive)).toBe(before);
  });
});
