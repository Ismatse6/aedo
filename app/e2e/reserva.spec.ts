import { expect, test, type Page } from '@playwright/test';
import { fakeServer, linked, SERVER } from './fake';

/** Las voces del dispositivo, simuladas: las de verdad dependen de cada equipo. */
const deviceVoices = (page: Page) =>
  page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    class Utterance extends EventTarget {
      voice = null; lang = ''; rate = 1; volume = 1;
      onstart?: () => void; onend?: () => void; onerror?: () => void; onboundary?: () => void;
      constructor(public text: string) { super(); }
    }
    let id: ReturnType<typeof setTimeout>;
    const list = [['Google Nube', 'es-ES'], ['Mónica', 'es-ES'], ['Paulina', 'es-MX'], ['Samantha', 'en-US']].map(([name, lang]) => ({ name, lang, voiceURI: name, localService: !name.startsWith('Google'), default: false }));
    const synth = Object.assign(new EventTarget(), {
      getVoices: () => list,
      cancel: () => clearTimeout(id),
      speak: (u: Utterance) => { said.push(`${(u.voice as { name?: string } | null)?.name}: ${u.text}`); u.onstart?.(); id = setTimeout(() => u.onend?.(), 600); },
    });
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true });
  });
const said = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said);
const sample = async (page: Page) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Probar con un texto de ejemplo' }).click();
  await expect(page.locator('.sheet h2').first()).toHaveText('El aedo ciego');
};

test('sin servidor lee con la voz del dispositivo desde el primer momento', async ({ page }) => {
  await deviceVoices(page);
  await sample(page);
  await expect(page.locator('.voicebtn')).toContainText('Mónica');
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => said(page)).toContainEqual('Mónica: El aedo ciego');
  await expect.poll(() => said(page)).toContainEqual(expect.stringContaining('Mónica: Se llamaba Demódoco.'));
});

test('dice qué voces del navegador mandan el texto por internet', async ({ page }) => {
  await deviceVoices(page);
  await sample(page);
  await page.locator('.voicebtn').click();
  const row = (name: string) => page.locator('li.v', { hasText: name });
  await expect(row('Nube')).toContainText('Necesita internet');
  await expect(row('Mónica')).toBeVisible();
  await expect(row('Mónica')).not.toContainText('internet');
});

test('si el servidor se apaga a media lectura, sigue otra voz desde la misma frase y luego la devuelve', async ({ page }) => {
  test.setTimeout(80000);
  await deviceVoices(page);
  const f = await fakeServer(page, { seconds: 0.5 });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(Array.from({ length: 70 }, (_, i) => `Esta es la frase número ${i + 1} de una historia que va despacio por el camino.`).join('\n\n'));
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.length).toBeGreaterThan(2);
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await expect(page.locator('.voicebtn')).toContainText('Voz de reserva', { timeout: 30000 });
  await expect(page.getByText('Tu servidor no responde.')).toBeVisible();
  // Ninguna frase se pierde entre la última del servidor y la primera de la reserva.
  const first = (await said(page))[0].replace('Mónica: ', '');
  expect(f.spoken.some((s) => s.text === first)).toBe(false);
  await page.unroute(`${SERVER}/**`);
  await fakeServer(page, { seconds: 0.5 });
  await expect(page.locator('.voicebtn')).toContainText('Dora', { timeout: 25000 });
});

test('con el servidor apagado desde el principio no hay que esperar', async ({ page }) => {
  await deviceVoices(page);
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await linked(page);
  await sample(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => said(page), { timeout: 5000 }).toContainEqual('Mónica: El aedo ciego');
});

test('se puede apagar la voz de reserva o elegir otra', async ({ page }) => {
  await deviceVoices(page);
  await fakeServer(page);
  await linked(page);
  await page.goto('./#/voice');
  await page.getByRole('button', { name: /^Paulina/ }).click();
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await page.goto('./#/');
  await page.reload();
  await sample(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => said(page)).toContainEqual('Paulina: El aedo ciego');
  await page.getByRole('button', { name: 'Pausar' }).click();
  await page.goto('./#/voice');
  await page.getByRole('switch', { name: /Voz de reserva/ }).click();
  await page.goto('./#/');
  await page.locator('.doc a, .resume a').last().click();
  await page.reload();
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(/no responde|No se puede|no tiene ninguna voz/, { timeout: 15000 });
});

test.describe('idioma', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('la app empieza en inglés aunque el dispositivo esté en español', async ({ page }) => {
    await page.goto('./');
    await expect(page.getByRole('heading', { name: 'What shall I read?' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.goto('./#/settings/look');
    await page.getByRole('radio', { name: 'Español' }).click();
    await expect(page.getByRole('heading', { name: 'Apariencia' })).toBeVisible();
  });
});
