import { expect, test, type Page } from '@playwright/test';
import { fakeServer, linked, SERVER } from './fake';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  errors.set(page, list);
  page.on('pageerror', (e) => list.push(String(e)));
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

const sample = async (page: Page) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Probar con un texto de ejemplo' }).click();
  await expect(page.locator('.sheet h2').first()).toHaveText('El aedo ciego');
};
const addText = async (page: Page, text: string, title = 'Prueba') => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(text);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
const current = (page: Page) => page.locator('.s.on');

test('lee en voz alta y avanza frase a frase', async ({ page }) => {
  const f = await fakeServer(page);
  await linked(page);
  await sample(page);
  await expect(current(page)).toHaveText('El aedo ciego');
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await expect(current(page)).toContainText('Se llamaba Demódoco', { timeout: 8000 });
  expect(f.spoken[0]).toMatchObject({ text: 'El aedo ciego', voice: 'ef_dora', lang: 'es' });
  expect(f.spoken.length).toBeGreaterThan(3);
  await page.getByRole('button', { name: 'Pausar' }).click();
  const at = await current(page).textContent();
  await page.waitForTimeout(900);
  expect(await current(page).textContent()).toBe(at);
});

test('en mitad de una frase larga no hay silencio entre trozo y trozo', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'En Safari suena todo en el mismo reproductor');
  await page.addInitScript(() => {
    const log: string[] = ((window as unknown as { log: string[] }).log = []);
    const seen = new WeakSet<HTMLMediaElement>();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith('blob:')) log.push('empieza');
      if (!seen.has(this)) this.addEventListener('ended', () => this.src.startsWith('blob:') && log.push('acaba'));
      seen.add(this);
      return play.call(this);
    };
  });
  const f = await fakeServer(page, { seconds: 1.5 });
  await linked(page);
  await addText(page, `Aquella mañana ${'el viento soplaba con fuerza entre los árboles de la orilla, y los marineros recogían las redes sin decir una palabra, '.repeat(9)}hasta que se hizo de noche.`);
  const n = await page.locator('.sheet .s').count();
  expect(n).toBeGreaterThan(3);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  // Each piece sounds once and in order.
  for (let i = 1; i < n; i++) await expect(page.locator('.sheet .s').nth(i)).toHaveClass(/on/, { timeout: 5000 });
  await expect(page.getByText('Terminado', { exact: true })).toBeVisible({ timeout: 5000 });
  const log = await page.evaluate(() => (window as unknown as { log: string[] }).log);
  expect(log.filter((x) => x === 'empieza')).toHaveLength(n);
  // The next one starts before the previous one ends. A busy computer may be late for one of them.
  const count = (upTo: number, what: string) => log.slice(0, upTo).filter((x) => x === what).length;
  const joined = log.filter((x, i) => x === 'empieza' && count(i, 'empieza') > count(i, 'acaba')).length;
  expect(joined).toBeGreaterThanOrEqual(n - 2);
  expect(new Set(f.spoken.map((x) => x.text)).size).toBe(f.spoken.length);
});

test('tocar una frase empieza a leer desde ella', async ({ page }) => {
  const f = await fakeServer(page, { seconds: 5 });
  await linked(page);
  await sample(page);
  const s = page.locator('.s', { hasText: 'Colgó la lira de un clavo' });
  await s.click();
  await expect(s).toHaveClass(/on/);
  await expect.poll(() => f.spoken.find((x) => x.priority === 0)?.text).toContain('Colgó la lira');
});

test('tocar entre dos líneas también vale', async ({ page }) => {
  const f = await fakeServer(page);
  await linked(page);
  await sample(page);
  const lyre = page.locator('.s', { hasText: 'Colgó la lira' });
  await lyre.evaluate((s) => s.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const at = await lyre.evaluate((s) => {
    const [a, b] = s.getClientRects();
    return { x: (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2, y: (a.bottom + b.top) / 2, gap: b.top - a.bottom };
  });
  expect(at.gap).toBeGreaterThan(1);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => f.spoken.find((x) => x.priority === 0)?.text).toContain('Colgó la lira');
});

test('no se salta la frase tocada aunque la voz tarde en llegar', async ({ page }) => {
  const f = await fakeServer(page, { seconds: 60, delay: 900 });
  await linked(page);
  await sample(page);
  await page.locator('.s', { hasText: 'Cuando todos saciaron' }).click();
  await expect.poll(() => f.spoken.length, { timeout: 6000 }).toBeGreaterThan(1);
  await expect(current(page)).toContainText('Cuando todos saciaron');
});

test('prepara la frase por la que ibas y la pide una sola vez', async ({ page }) => {
  const f = await fakeServer(page, { seconds: 60 });
  await linked(page);
  await sample(page);
  await expect.poll(() => f.spoken.map((s) => s.text)).toEqual(['El aedo ciego']);
  await page.waitForTimeout(400);
  expect(f.spoken).toHaveLength(1);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.length).toBeGreaterThan(2);
  expect(f.spoken.filter((s) => s.text === 'El aedo ciego')).toHaveLength(1);
});

test('recuerda la posición al volver', async ({ page }) => {
  await fakeServer(page, { seconds: 60 });
  await linked(page);
  await sample(page);
  await page.locator('.s', { hasText: 'Cuando todos saciaron' }).click();
  await expect(current(page)).toContainText('Cuando todos saciaron');
  await page.getByRole('button', { name: 'Volver' }).click();
  await expect(page.getByText('Seguir escuchando')).toBeVisible();
  await page.reload();
  await page.locator('.doc a').first().click();
  await expect(current(page)).toContainText('Cuando todos saciaron');
});

test('reintenta si el servidor falla y avisa si no se recupera', async ({ page }) => {
  const f = await fakeServer(page, { fail: 1 });
  await linked(page);
  await sample(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.length, { timeout: 8000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pausar' }).click();
  f.fail = 1000;
  const ulises = page.locator('.s', { hasText: 'Era Ulises' });
  await ulises.evaluate((s) => s.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300); // the paragraphs take their real height as they come into view
  await ulises.click();
  await expect(page.getByRole('alert')).toContainText('no ha podido generar', { timeout: 12000 });
  f.fail = 0;
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByRole('alert')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

test('una frase que la voz no puede decir no detiene la lectura', async ({ page }) => {
  const f = await fakeServer(page, { mute: 'segunda' });
  await linked(page);
  await addText(page, 'Esta es la primera frase de la prueba.\n\nEsta es la segunda frase y siempre falla.\n\nEsta es la tercera frase de la prueba.\n\nY esta es la cuarta frase, la última.');
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(current(page)).toContainText('cuarta', { timeout: 15000 });
  expect(f.spoken.some((s) => s.text.includes('tercera'))).toBe(true);
  await expect(page.getByRole('alert')).toBeHidden();
});

test('lo ya escuchado suena sin conexión', async ({ page }) => {
  const f = await fakeServer(page);
  await linked(page);
  await addText(page, 'Primera frase, bastante larga para ir sola en su trozo. Segunda frase, también larga para ir sola en su trozo.');
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.getByText('Terminado', { exact: true })).toBeVisible({ timeout: 8000 });
  const n = f.spoken.length;
  f.fail = 1000;
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect(page.getByText('Terminado', { exact: true })).toBeHidden();
  await expect(page.getByText('Terminado', { exact: true })).toBeVisible({ timeout: 8000 });
  expect(f.spoken.length).toBe(n);
});

test('se enlaza desde el código QR', async ({ page, isMobile, browserName }) => {
  await fakeServer(page);
  await page.goto(`./#/pair?code=BCDF-2345&server=${encodeURIComponent(SERVER)}`);
  if (isMobile && browserName === 'chromium') {
    // The code works once: on Android the app comes first.
    const app = await page.getByRole('link', { name: 'Abrir en la aplicación' }).getAttribute('href');
    expect(app).toContain(`intent://pair?code=BCDF-2345&server=${encodeURIComponent(SERVER)}#Intent;scheme=aedo;`);
    await page.getByRole('button', { name: 'Seguir en el navegador' }).click();
  } else {
    await expect(page.getByText('¿Enlazar este servidor?')).toBeVisible();
    await page.getByRole('button', { name: 'Conectar', exact: true }).click();
  }
  await expect(page.getByText('Conectado a Torre')).toBeVisible();
  await page.goto('./#/voice');
  await expect(page.getByText('RTX 5080')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dora español' })).toBeVisible();
});

test('detecta el servidor de este mismo ordenador', async ({ page, isMobile }) => {
  test.skip(isMobile, 'en el móvil, localhost es el propio móvil');
  await fakeServer(page);
  await page.goto('./#/connect');
  await page.getByRole('button', { name: 'Usar este servidor' }).click();
  await expect(page.getByText('Conectado a Torre')).toBeVisible();
});

test('en el móvil da una dirección corta y en el ordenador la orden', async ({ page, isMobile }) => {
  await page.goto('./#/connect');
  await expect(page.locator('.cmd code')).toHaveText(isMobile ? /^[\w.-]+$/ : /install\.(sh|ps1)/);
});

test('explica un código incorrecto', async ({ page }) => {
  await fakeServer(page);
  await page.goto('./#/connect');
  await page.getByPlaceholder('Enlace o dirección del servidor').fill('localhost:7333');
  await page.getByRole('button', { name: 'Conectar', exact: true }).click();
  await page.getByPlaceholder('ABCD-EFGH').fill('XXXX-9999');
  await page.getByRole('button', { name: 'Conectar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('no es válido o ha caducado');
});

test('busca dentro del documento sin fijarse en los acentos', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await sample(page);
  // On a phone it is in the menu.
  if (await page.getByRole('button', { name: 'Buscar en el documento' }).isHidden()) await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole(await page.getByRole('menu').isVisible() ? 'menuitem' : 'button', { name: 'Buscar en el documento' }).click();
  await page.getByRole('searchbox').fill('demodoco');
  await expect(page.locator('output')).toHaveText('1 / 1');
  await page.getByRole('searchbox').fill('lira');
  await expect(page.locator('output')).toContainText('1 / ');
});

test('añade un artículo desde un enlace', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Desde un enlace' }).click();
  await page.getByPlaceholder('https://…').fill('ejemplo.com/a');
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toContainText('El faro de la isla');
  await expect(page.locator('.sheet')).not.toContainText('Menú');
});

test('elimina con opción de deshacer', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await sample(page);
  await page.getByRole('button', { name: 'Volver' }).click();
  await page.locator('.doc').getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await expect(page.locator('.doc')).toHaveCount(0);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.locator('.doc')).toHaveCount(1);
  await page.locator('.doc a').click();
  await expect(page.locator('.sheet')).toContainText('Demódoco');
});

test('cambia el aspecto y lo recuerda', async ({ page }) => {
  await sample(page);
  await page.getByRole('button', { name: 'Aspecto' }).click();
  await page.getByRole('radio', { name: 'Papiro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'papyrus');
  await page.getByRole('button', { name: 'Cerrar' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'papyrus');
});

test('funciona sin conexión una vez visitada', async ({ page, context }, info) => {
  test.skip(info.project.name === 'iphone', 'necesita el service worker');
  await sample(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(async () => !!(await caches.match('./')))).toBe(true);
  await context.setOffline(true);
  await page.goto('./');
  await expect(page.locator('.doc')).toHaveCount(1);
});

test('ninguna pantalla se desborda a lo ancho', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await sample(page);
  for (const [w, h] of [[320, 640], [768, 900]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const r of ['/', '/voice', '/settings', '/settings/look', '/settings/reading', '/settings/server', '/settings/engines', '/settings/about', '/settings/licenses', '/connect']) {
      await page.goto(`./#${r}`);
      await page.waitForTimeout(150);
      const over = await page.evaluate(() => {
        const out: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth) out.push('html');
        document.querySelectorAll('.scroll, .page, .side, .tabs, .track, .track span').forEach((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'none' && out.push(e.className));
        return out;
      });
      expect(over, `${r} a ${w}px`).toEqual([]);
    }
  }
});

test('las licencias se leen desde Acerca de', async ({ page }) => {
  await page.goto('./#/settings/about');
  await expect(page.locator('.legal')).toContainText('© 2026 ismatse6');
  await expect(page.locator('.legal a').first()).toHaveAttribute('href', 'https://github.com/Ismatse6/aedo');
  await expect(page.locator('.legal a[href="https://github.com/sponsors/Ismatse6"]')).toHaveCount(1);
  await expect(page.locator('.legal a[href*="/#priva"]')).toHaveCount(1);
  await page.locator('.legal a[href="#/settings/licenses"]').click();
  const all = page.locator('.licenses details');
  await expect(all.first()).toContainText('AGPL-3.0-or-later');
  await all.first().locator('summary').click();
  await expect(all.first().locator('pre')).toContainText('GNU AFFERO GENERAL PUBLIC LICENSE');
  await expect(all.filter({ hasText: 'react-dom' })).toHaveCount(1);
});

test('encuentra el servidor en otra dirección al salir de casa', async ({ page }) => {
  const away = 'http://torre.localhost:7444';
  await fakeServer(page, { addresses: [away] });
  const far = await fakeServer(page, {}, away);
  await linked(page);
  await sample(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aedo.settings'))).toContain(away);
  // The home address stops answering.
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => far.spoken.length, { timeout: 8000 }).toBeGreaterThan(0);
  await page.reload();
  await page.goto('./#/settings/server');
  await expect(page.locator('.srvcard')).toContainText('torre.localhost:7444');
  await expect(page.locator('.srvcard .dot')).toHaveClass(/online/);
});

test('no entrega la clave a otro equipo que use la misma dirección', async ({ page }) => {
  const other = 'http://torre.localhost:7444';
  const keys: string[] = [];
  await page.route(`${other}/**`, (r) => {
    // Signed, but without the key: what it hears is of no use to it.
    if (/^(?!Aedo )|tok/.test(r.request().headers().authorization ?? 'Aedo ')) keys.push(r.request().url());
    return r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, json: { app: 'aedo', id: 'intruso', name: 'X', version: '1' } });
  });
  await fakeServer(page, { addresses: [other] });
  await linked(page);
  await sample(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('aedo.settings'))).toContain(other);
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await page.goto('./#/voice');
  await page.reload();
  await expect(page.locator('.card .dot.offline')).toBeVisible();
  expect(keys).toEqual([]);
});

test('con el servidor apagado lo dice una sola vez', async ({ page }) => {
  // This device only speaks another language.
  await page.addInitScript(() => (SpeechSynthesis.prototype.getVoices = () => [{ voiceURI: 'x', name: 'X', lang: 'ko-KR', localService: true, default: true }] as SpeechSynthesisVoice[]));
  await linked(page);
  await page.route(`${SERVER}/**`, (r) => r.abort());
  await page.goto('./#/voice');
  await expect(page.locator('.card .dot.offline')).toBeVisible();
  await expect(page.getByText('No se llega al servidor.')).toHaveCount(1);
  await expect(page.getByText('No hay voces')).toHaveCount(0);
});

test('enlaza otro dispositivo y quita uno', async ({ page }) => {
  const f = await fakeServer(page);
  f.devices.push({ id: 'd2', name: 'Móvil viejo', created: 1766600000, seen: 1766600000, me: false });
  await linked(page);
  await page.goto('./#/settings/server');
  await page.getByRole('button', { name: 'Dispositivos' }).click();
  await expect(page.locator('dialog output')).toHaveText('BCDF-2345');
  await expect(page.locator('dialog')).toContainText('Este dispositivo');
  await page.getByRole('listitem').filter({ hasText: 'Móvil viejo' }).getByRole('button', { name: 'Quitar' }).click();
  await expect(page.locator('dialog')).not.toContainText('Móvil viejo');
});

test('cambia sola al otro servidor de un equipo con dos sistemas', async ({ page }) => {
  // Both systems share the address: only the identity tells them apart.
  const f = await fakeServer(page);
  await page.addInitScript((url) => {
    if (localStorage.getItem('aedo.settings')?.includes('servers')) return;
    const s = (id: string, token: string) => ({ id, name: id, kind: 'aedo', url, token, addedAt: 1 });
    localStorage.setItem('aedo.settings', JSON.stringify({ uiLang: 'es', catalog: false, onboarded: true, activeServer: 'windows', servers: [s('windows', 'otra'), s('srv1', 'tok')], voices: { es: { source: 'windows', engine: 'kokoro', id: 'em_alex', name: 'Álex', lang: 'es' } } }));
  }, SERVER);
  await sample(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken[0]?.voice).toBe('em_alex');
});

test('suelta la tarjeta gráfica y la despierta al abrir un documento', async ({ page }) => {
  const f = await fakeServer(page);
  await linked(page);
  await sample(page);
  await page.goto('./#/voice');
  await page.getByRole('link', { name: /Motores de voz/ }).click();
  const card = page.locator('.eng').filter({ hasText: 'Kokoro' });
  await card.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Liberar la tarjeta gráfica' }).click();
  await expect(card.getByText('En reposo')).toBeVisible();
  expect(f.resting).toBe(true);
  await page.goto('./#/');
  await page.reload();
  await page.locator('.doc a').first().click();
  await expect.poll(() => f.resting).toBe(false);
});

test('espera a que vuelva la conexión en mitad de una lectura', async ({ page }) => {
  const f = await fakeServer(page, { seconds: 0.2 });
  await linked(page);
  await sample(page);
  await page.getByRole('button', { name: 'Escuchar', exact: true }).click();
  await expect.poll(() => f.spoken.length).toBeGreaterThan(2);
  await page.route('http://localhost:7333/**', (r) => r.abort());
  await page.waitForTimeout(7000);
  const before = f.spoken.length;
  await expect(page.getByRole('button', { name: 'Pausar', exact: true })).toBeVisible();
  await page.unroute('http://localhost:7333/**');
  await fakeServer(page, f);
  await expect.poll(() => f.spoken.length, { timeout: 9000 }).toBeGreaterThan(before);
});

test('con el móvil tumbado o muy estrecho, el texto manda y los mandos caben', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 });
  await sample(page);
  const text = await page.locator('.text').boundingBox();
  expect(text!.height).toBeGreaterThan(230);
  await page.setViewportSize({ width: 320, height: 568 });
  const play = await page.locator('.playbtn').boundingBox();
  expect(Math.abs(play!.width - play!.height)).toBeLessThan(1);
  const last = await page.locator('.ctl .right > :last-child').boundingBox();
  expect(last!.x + last!.width).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Aspecto' }).click();
  const boxes = await page.locator('.themes button').evaluateAll((l) => l.map((b) => [b.scrollWidth, b.clientWidth]));
  for (const [need, has] of boxes) expect(need).toBeLessThanOrEqual(has);
});

test('el menú de un libro siempre se ve entero', async ({ page }) => {
  await sample(page);
  for (const [width, height] of [[320, 568], [740, 360], [820, 1180]]) {
    await page.setViewportSize({ width, height });
    await page.goto('./#/');
    await page.getByRole('button', { name: 'Más opciones' }).first().click();
    // Where it ends up, not where it is halfway through opening.
    await page.locator('.menu').evaluate((m) => Promise.all(m.getAnimations().map((x) => x.finished)));
    const menu = await page.locator('.menu').boundingBox();
    const area = await page.locator('.scroll').boundingBox();
    expect(menu!.y).toBeGreaterThanOrEqual(area!.y);
    expect(menu!.y + menu!.height).toBeLessThanOrEqual(area!.y + area!.height);
    expect(menu!.x + menu!.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
  }
});

test('al girar el móvil o cambiar la letra, sigue delante lo que estabas leyendo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: /pegar/i }).click();
  await page.locator('textarea').fill(Array.from({ length: 90 }, (_, i) => `Este es el párrafo número ${i + 1}, y ocupa un par de líneas para que la página cambie de forma al girar.`).join('\n\n'));
  await page.locator('dialog').getByRole('button', { name: /guardar|añadir/i }).last().click();
  await expect(page.locator('.sheet .s').first()).toBeVisible();
  await page.locator('.text').evaluate((b) => b.scrollTo(0, 3000));
  const top = () => page.evaluate(() => {
    const y = document.querySelector('.text')!.getBoundingClientRect().top + 8;
    return Number(/\d+/.exec([...document.querySelectorAll('.sheet .s')].find((e) => e.getBoundingClientRect().bottom > y)!.textContent!)![0]);
  });
  const here = await top();
  expect(here).toBeGreaterThan(5);
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => Math.abs((await top()) - here)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Aspecto' }).click();
  await page.locator('dialog input[type=range]').first().fill('28');
  await expect.poll(async () => Math.abs((await top()) - here)).toBeLessThanOrEqual(1);
});
