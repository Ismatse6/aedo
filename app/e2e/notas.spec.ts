import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { fakeServer, linked, type Shelf } from './fake';

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(() => expect(errors).toEqual([]));

const day = (i: number) => `El día ${i} Ana salió al camino muy temprano y no volvió hasta la noche. Traía los bolsillos llenos de piedras del río ${i}.`;
const story = (n = 80) => Array.from({ length: n }, (_, i) => day(i + 1)).join('\n\n');
const addText = async (page: Page, title: string, text: string) => {
  await page.goto('./#/');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.getByRole('button', { name: 'Pegar texto' }).click();
  await page.getByPlaceholder('Título (opcional)').fill(title);
  await page.getByRole('textbox', { name: 'Pegar texto' }).fill(text);
  await page.locator('dialog').getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(page.locator('.sheet')).toBeVisible();
};
/** The bar at the bottom, taken to a point of the document. */
const drag = async (page: Page, to: number) => {
  await page.locator('.rail input').evaluate((e: HTMLInputElement, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, String(v));
    e.dispatchEvent(new Event('input', { bubbles: true }));
  }, to);
  await page.waitForTimeout(450);
};
/** Safari does not hold the text still while it measures the paragraphs that come near: a finger takes longer than that. */
const tap = async (page: Page, text: string) => {
  const s = page.locator('.s', { hasText: text }).first();
  // The text may still be on its way somewhere else.
  const where = () => s.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  for (let was = NaN, i = 0; i < 12 && was !== (was = await where()); i++) {
    await s.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
  }
  await s.click();
};
const menu = async (page: Page, name: string | RegExp) => {
  await page.locator('.bar').getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name }).click();
};
const write = async (page: Page, text: string) => {
  await page.locator('dialog textarea').last().fill(text);
  await page.locator('dialog').last().getByRole('button', { name: 'Guardar' }).click();
};
const here = (page: Page) => page.getByRole('button', { name: 'Poner una nota en esta frase' });

test('al arrastrar la barra se ve siempre la frase que suena y su palabra', async ({ page }) => {
  await fakeServer(page, { seconds: 3 });
  await linked(page);
  await addText(page, 'Piedras', story(160));
  await page.locator('.playbtn').click();
  for (const [i, to] of [0.5, 0.05, 0.9, 0.3, 0.97].entries()) {
    // Someone has moved the text with the finger before, so it was not following the voice.
    await page.locator('.text').evaluate((e, up) => {
      e.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      e.scrollTop += up ? -4000 : 4000;
    }, i % 2);
    if (i) await expect(page.getByRole('button', { name: 'Ir a la voz' })).toBeVisible();
    await drag(page, to);
    await expect(page.locator('.s.on')).toBeInViewport({ ratio: 0.9 });
    await expect(page.getByRole('button', { name: 'Ir a la voz' })).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => {
        const w = [...(CSS.highlights?.get('aedo-word') ?? [])][0] as Range | undefined;
        return !('highlights' in CSS) || !!(w && document.querySelector('.s.on')!.contains(w.startContainer));
      }))
      .toBe(true);
  }
});

test('la barra obedece a un dedo que se tuerce', async ({ page }, info) => {
  test.skip(info.project.name !== 'movil', 'Solo Chrome deja mover un dedo de verdad');
  test.slow();
  await fakeServer(page, { seconds: 3 });
  await linked(page);
  await addText(page, 'Piedras', story(400));
  await page.locator('.playbtn').click();
  const cdp = await page.context().newCDPSession(page);
  const finger = (type: string, x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const bar = page.locator('.rail input');
  const at = async () => Number(await bar.inputValue());
  // How far the finger strays up or down, even before it moves along the bar.
  for (const [to, stray] of [[0.6, 0], [0.2, -25], [0.9, 60], [0.35, -200], [0.75, 12]]) {
    const r = (await bar.boundingBox())!;
    const y = r.y + r.height / 2;
    const x = (f: number) => r.x + 8 + f * (r.width - 16);
    const from = await at();
    await finger('touchStart', x(from), y);
    await finger('touchMove', x(from) + 1, y + stray / 2);
    for (let k = 1; k <= 6; k++) await finger('touchMove', x(from + ((to - from) * k) / 6), y + stray);
    await page.waitForTimeout(400);
    await finger('touchEnd');
    await expect.poll(async () => Math.abs((await at()) - to)).toBeLessThan(0.02);
    await expect(page.locator('.s.on')).toBeInViewport({ ratio: 0.9 });
    const n = Number(await page.locator('.s.on').getAttribute('data-s'));
    expect(Math.abs(n / (await page.locator('.s').count()) - to)).toBeLessThan(0.03);
  }
  // Touching the needle without moving it, or swiping up from the bar, leaves the reading where it is.
  const r = (await bar.boundingBox())!;
  const was = await at();
  await finger('touchStart', r.x + 60, r.y + r.height / 2);
  for (let k = 1; k <= 5; k++) await finger('touchMove', r.x + 60, r.y - k * 40);
  await finger('touchEnd');
  await page.waitForTimeout(400);
  expect(Math.abs((await at()) - was)).toBeLessThan(0.02);
});

test('si el texto de alrededor cambia de tamaño al llegar, la frase no se pierde de vista', async ({ page }) => {
  await fakeServer(page, { seconds: 4 });
  await linked(page);
  await addText(page, 'Largo', story(300));
  await page.locator('.playbtn').click();
  await drag(page, 0.6);
  await expect(page.locator('.s.on')).toBeInViewport({ ratio: 0.9 });
  // A slow phone measures the paragraphs above just after the voice has gone on, and everything moves several screens.
  await page.locator('.text').evaluate((box) => {
    (box as HTMLElement).style.overflowAnchor = 'none';
    const was = box.querySelector('.s.on');
    const o = new MutationObserver(() => {
      if (!box.querySelector('.s.on') || box.querySelector('.s.on') === was) return;
      o.disconnect();
      requestAnimationFrame(() => {
        (box.querySelector('.sheet')!.firstElementChild as HTMLElement).style.paddingTop = '4000px';
        document.body.dataset.moved = '1';
      });
    });
    o.observe(box, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  await expect(page.locator('body[data-moved]')).toBeAttached({ timeout: 12000 });
  await expect(page.locator('.s.on')).toBeInViewport({ ratio: 0.9, timeout: 1500 });
});

test('cambiar el idioma del texto no mueve de sitio', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await addText(page, 'Piedras', story());
  await tap(page, 'piedras del río 47.');
  await page.getByRole('button', { name: 'Pausar' }).click();
  const at = (await page.locator('.s.on').textContent())!;
  for (const lang of ['en', 'ja', 'es']) {
    await page.getByRole('button', { name: 'Aspecto' }).click();
    await page.getByLabel('Idioma del texto').selectOption(lang);
    await page.keyboard.press('Escape');
    await expect(page.locator('.s.on')).toContainText(at.slice(0, 20));
    await expect(page.locator('.s.on')).toBeInViewport();
  }
  await page.waitForTimeout(700);
  await page.reload();
  await expect(page.locator('.s.on')).toHaveText(at);
});

test('siempre se puede volver a donde estabas, y los marcapáginas van aparte', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await addText(page, 'Piedras', story());
  const pause = () => page.getByRole('button', { name: 'Pausar' }).click();
  const back = page.getByRole('button', { name: /^Volver a la página/ });
  const mark = page.getByRole('button', { name: 'Marcapáginas', exact: true });
  await tap(page, 'El día 30 Ana');
  await pause();
  await expect(back).toBeHidden();
  // Putting one does not take the way back away.
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  await mark.click();
  await expect(mark).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-mk]')).toContainText('día 30 ');
  await drag(page, 0.9);
  await expect(page.locator('.s.on')).not.toContainText('día 30 ');
  await expect(mark).toHaveAttribute('aria-pressed', 'false');
  // The notice of the bookmark is still there, and does not cover it.
  await expect(page.getByText('Marcapáginas en la página 3')).toBeVisible();
  await back.click({ timeout: 1500 });
  await expect(page.locator('.s.on')).toContainText('día 30 ');
  await expect(back).toBeHidden();

  // As many as one wants, and they are still there another day.
  await tap(page, 'El día 70 Ana');
  await pause();
  await mark.click();
  await page.getByRole('button', { name: 'Ver todos' }).click();
  const list = page.getByRole('dialog', { name: 'Marcapáginas' });
  await expect(list.locator('li')).toHaveCount(2);
  await expect(list.locator('li').first()).toContainText('día 30 ');
  await expect(list.locator('li').first()).toContainText(/Página \d+/i);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  await page.reload();
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Marcapáginas (2)' }).click();
  await list.getByText('El día 30 Ana').click();
  await expect(list).toBeHidden();
  await expect(page.locator('.s.on')).toContainText('día 30 ');

  // The same button takes it away, and it can be undone.
  await mark.click();
  await expect(page.locator('[data-mk]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.locator('[data-mk]')).toHaveCount(2);
});

test('tras un buen rato leyendo en otro sitio, ya no se ofrece volver', async ({ page }) => {
  await fakeServer(page, { seconds: 0.05 });
  await linked(page);
  await addText(page, 'Piedras', story());
  await tap(page, 'El día 10 Ana');
  await drag(page, 0.6);
  const back = page.getByRole('button', { name: /^Volver a la página/ });
  await expect(back).toBeVisible();
  await expect(back).toBeHidden({ timeout: 15000 });
});

test('pone notas en la frase que suena, en unas palabras y en el libro, y salen en Word', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await addText(page, 'Piedras', story());
  await tap(page, 'El día 20 Ana');
  // While writing, the voice waits.
  await here(page).click();
  await expect(page.locator('dialog blockquote')).toContainText('El día');
  await expect(page.locator('.playbtn')).toHaveAttribute('aria-label', 'Escuchar');
  await write(page, 'Como mi abuela <3 & «co»\n\nBuscar esa foto.');
  await expect(page.getByRole('button', { name: 'Pausar' })).toBeVisible();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.locator('.sheet .pin')).toHaveCount(1);

  await page.locator('.s', { hasText: 'El día 2 Ana' }).evaluate((e) => {
    e.scrollIntoView({ block: 'center' });
    const r = document.createRange();
    r.setStart(e.firstChild!, 9);
    r.setEnd(e.firstChild!, 13);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await page.getByRole('button', { name: 'Poner una nota en lo seleccionado' }).click();
  await expect(page.locator('dialog blockquote')).toHaveText('Ana');
  // Closing it is not losing it.
  await page.locator('dialog textarea').fill('¿Quién es?');
  // Nor is leaving the app halfway.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete (document as { visibilityState?: string }).visibilityState;
  });
  await expect(page.locator('.sheet .pin')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sheet .pin')).toHaveCount(2);

  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('.sheet .pin')).toHaveCount(2);
  await menu(page, 'Notas (2)');
  await page.getByRole('button', { name: 'Escribir sobre el libro' }).click();
  await write(page, 'Para leerlo otra vez.');
  await expect(page.locator('.slip .written')).toHaveText(['Para leerlo otra vez.', '¿Quién es?', /Como mi abuela/]);
  await expect(page.getByText('solo las ves tú')).toBeVisible();

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Pasar a Word' }).click()]);
  expect(file.suggestedFilename()).toBe('Notas de Piedras.docx');
  const xml = await (await JSZip.loadAsync(await readFile(await file.path()))).file('word/document.xml')!.async('string');
  const words = xml.replace(/<w:br\/>|<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');
  expect(words).toContain('Sobre el libro\nPara leerlo otra vez.\n');
  expect(words).toMatch(/Ana \(página 1\)\n¿Quién es\?\n/);
  expect(words).toContain('Como mi abuela &lt;3 &amp; «co»\nBuscar esa foto.\n');

  // To the text, changing one and deleting it.
  await page.locator('.slip', { hasText: '¿Quién es?' }).getByRole('button', { name: /^Ir al texto/ }).click();
  await expect(page.locator('.s.on')).toContainText('El día 2 ');
  await page.getByRole('button', { name: 'Abrir la nota: ¿Quién es?' }).click();
  await write(page, 'La niña del río');
  await page.getByRole('button', { name: 'Abrir la nota: La niña del río' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.locator('.sheet .pin')).toHaveCount(1);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.locator('.sheet .pin')).toHaveCount(2);
});

test('un libro con notas no se borra sin preguntar, y al deshacer vuelven', async ({ page }) => {
  await fakeServer(page);
  await linked(page);
  await addText(page, 'Piedras', story(5));
  await here(page).click();
  await write(page, 'Mía');
  await page.locator('.bar').getByRole('button', { name: 'Más opciones' }).click();
  await expect(page.getByRole('menuitem', { name: 'Notas (1)' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await expect(page.locator('dialog')).toContainText('has escrito 1 nota');
  await page.locator('dialog').getByRole('button', { name: 'Cancelar' }).click();
  await page.locator('.doc').getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.locator('.doc')).toHaveCount(0);
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await page.locator('.doc a').click();
  await expect(page.locator('.sheet .pin')).toHaveCount(1);
});

test('los demás solo leen las notas que se dejan leer', async ({ page, browser }, info) => {
  const shelf: Shelf = { rev: 1, books: {} };
  await fakeServer(page, { shelf });
  await linked(page);
  await addText(page, 'Piedras', story(6));
  // Not on the server yet: there is no one to show them to.
  await here(page).click();
  await expect(page.getByRole('switch', { name: 'Que puedan leerla los demás' })).toHaveCount(0);
  await write(page, 'Mi secreto');
  await menu(page, 'Subir a Torre');
  await expect.poll(() => Object.keys(shelf.books).length).toBe(1);
  await tap(page, 'El día 3 Ana');
  await page.getByRole('button', { name: 'Pausar' }).click();
  const share = page.getByRole('switch', { name: 'Que puedan leerla los demás' });
  await expect(async () => {
    await here(page).click();
    await expect(share).toBeVisible({ timeout: 300 }).catch(async (e) => {
      await page.keyboard.press('Escape');
      throw e;
    });
  }).toPass();
  await share.click();
  await page.getByLabel('Tu nombre, para firmarla').fill('Ana');
  await write(page, 'Para que la leas');
  const kept = () => JSON.stringify(Object.values(shelf.books)[0].notes ?? {});
  await expect.poll(kept).toContain('Para que la leas');
  expect(kept()).not.toContain('secreto');

  const context = await browser.newContext(info.project.use as object);
  const dad = await context.newPage();
  dad.on('pageerror', (e) => errors.push(String(e)));
  await fakeServer(dad, { shelf });
  await linked(dad);
  await dad.goto('./');
  await dad.getByRole('button', { name: 'Ver el libro de Torre' }).click();
  await dad.getByRole('link', { name: 'Abrir «Piedras»' }).click();
  await expect(dad.locator('.sheet .pin')).toHaveCount(1);
  await dad.locator('.pin.theirs').click();
  await expect(dad.locator('dialog')).toContainText('Nota de Ana');
  await expect(dad.locator('dialog')).toContainText('Para que la leas');
  await expect(dad.locator('dialog textarea')).toHaveCount(0);

  // It can stop being read, also by whoever has it open.
  await page.getByRole('button', { name: 'Abrir la nota: Para que la leas' }).click();
  await share.click();
  await page.locator('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect.poll(kept).not.toContain('Para que la leas');
  shelf.rev++;
  await expect(dad.locator('dialog')).toHaveCount(0, { timeout: 10000 });
  await expect(dad.locator('.pin')).toHaveCount(0);
  await context.close();
  await expect(page.locator('.sheet .pin')).toHaveCount(2);
});
