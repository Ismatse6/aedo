import { expect, test, type Page } from '@playwright/test';
import { fakeServer, homeOf, linked, type Fake } from './fake';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  errors.set(page, list);
  page.on('pageerror', (e) => list.push(String(e)));
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

const voice = { id: 'kokoro', name: 'Homero', kind: 'voice', mb: 5200, about: false, busy: true };
const hermes = { id: 'hermes', name: 'Hermes', kind: 'text', mb: 7400, about: true, busy: true };
const quiet = { paused: false, parts: [voice], jobs: [], listening: 0, others: 300 };
const people = [
  { id: 0, name: 'Marta', others: [], gender: 'f' as const, age: 1, about: '' },
  { id: 1, name: 'Tomás', others: [], gender: 'm' as const, age: 2, about: '' },
];
const tight = {
  fits: false,
  why: 'voice' as const,
  ways: [
    { how: 'turn', name: 'Hermes', mb: 7400, pace: 1, sure: false },
    { how: 'wait', name: 'Hermes', mb: 7400, pace: 1, sure: false },
    { how: 'small', name: 'Iris', mb: 2100, pace: 5, sure: false },
  ],
};

const novel = '—Has tardado mucho —dijo Marta—. Pensé que ya no vendrías esta noche.\n\n—El camino estaba cortado —contestó Tomás.\n\nLos dos se quedaron mirando el agua, que subía despacio por la escalera de piedra.';
const start = async (page: Page, o: Partial<Fake> = {}) => {
  const f = await fakeServer(page, { seconds: 0.3, turns: ['en', 'es'], turned: 100, cast: { people }, card: { ...quiet }, ...o });
  await linked(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Añadir', exact: true }).first().click();
  await page.locator('input[type=file][accept]').first().setInputFiles({ name: 'El puerto.txt', mimeType: 'text/plain', buffer: Buffer.from(novel) });
  await expect(page.locator('.sheet .s').first()).toBeVisible();
  return f;
};
const characters = async (page: Page) => {
  await page.locator('.castbtn').click();
  return page.getByRole('dialog', { name: 'Personajes' });
};
const turn = async (page: Page) => {
  await page.getByRole('button', { name: 'Traducir', exact: true }).click();
  return page.getByRole('dialog', { name: 'Traducir' });
};

test('se ve qué ocupa la tarjeta, y quien administra libera la voz y para los trabajos', async ({ page }) => {
  const jobs = [
    { kind: 'translate', state: 'working', p: 0.42, left: 720, title: 'El puerto', mine: true },
    { kind: 'audio', state: 'queued', p: 0, left: null, title: null, mine: false },
  ];
  const f = await fakeServer(page, { card: { ...quiet, parts: [voice, hermes], jobs, listening: 2 } });
  await linked(page);
  await page.goto('./#/settings/card');
  const here = page.locator('.pref');
  await expect(here).toContainText('12,6 GB de 16 GB en uso');
  await expect(here.getByRole('listitem').filter({ hasText: 'Homero' })).toContainText('5,1 GB');
  await expect(here.getByRole('listitem').filter({ hasText: 'Hermes' })).toContainText('≈ 7,2 GB');
  await expect(here.getByRole('listitem').filter({ hasText: 'Libre' })).toContainText('3,4 GB');
  await expect(here).toContainText('Escuchan 2 dispositivos. La voz se carga una sola vez para todos.');
  await expect(here).toContainText('Traducción · El puerto');
  await expect(here).toContainText('En marcha · 42 % · Quedan 12 min');
  await expect(here).toContainText('Descarga de audio · de otro dispositivo');
  // Stopping the jobs frees what worked for them.
  await here.getByRole('button', { name: 'Parar los trabajos y liberar Hermes' }).click();
  await expect(here.getByRole('switch', { name: 'Pausar trabajos' })).toBeChecked();
  await expect(here.getByRole('listitem').filter({ hasText: 'Hermes' })).toHaveCount(0);
  await expect(here).toContainText('En pausa · 42 %');
  await here.getByRole('switch', { name: 'Pausar trabajos' }).click();
  await expect(here).toContainText('En marcha');
  expect(f.card!.paused).toBe(false);
  // In the middle of a sentence it is not taken away.
  await expect(here.getByRole('button', { name: 'Liberar Homero' })).toBeDisabled();
  f.card!.parts = [{ ...voice, busy: false }];
  await here.getByRole('button', { name: 'Liberar Homero' }).click();
  await expect.poll(() => f.resting).toBe(true);
  await expect(here.getByRole('listitem').filter({ hasText: 'Homero' })).toHaveCount(0);
});

test('quien no administra lo ve, pero no lo toca', async ({ page }) => {
  await fakeServer(page, { home: homeOf({ use: 'personal', owner: false }), card: { ...quiet, paused: true } });
  await linked(page);
  await page.goto('./#/settings');
  await page.getByRole('link', { name: /Tarjeta gráfica/ }).click();
  const here = page.locator('.pref');
  await expect(here).toContainText('Homero');
  await expect(here).toContainText('Los trabajos están en pausa');
  await expect(here.getByRole('button')).toHaveCount(0);
  await expect(here.getByRole('switch')).toHaveCount(0);
});

test('sin tarjeta también se reanudan los trabajos que quedaron en pausa', async ({ page }) => {
  const f = await fakeServer(page, { card: { ...quiet, parts: [], paused: true }, cpu: true });
  await linked(page);
  await page.goto('./#/settings');
  await page.getByRole('link', { name: /Tarjeta gráfica/ }).click();
  await page.getByRole('switch', { name: 'Pausar trabajos' }).click();
  await expect.poll(() => f.card!.paused).toBe(false);
});

test('un servidor anterior no enseña nada de la tarjeta', async ({ page }) => {
  await start(page, { card: null });
  const roles = await characters(page);
  await expect(roles.getByRole('button', { name: 'Analizar personajes' })).toBeVisible();
  await expect(roles.locator('.plan')).toHaveCount(0);
  await page.goto('./#/settings');
  await expect(page.getByRole('link', { name: /Motores de voz/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Tarjeta gráfica/ })).toHaveCount(0);
});

test('antes de analizar se sabe lo que ocupa y lo que tarda', async ({ page }) => {
  const f = await start(page, { plans: { cast: { fits: true, ahead: 600 } } });
  const roles = await characters(page);
  await expect(roles).toContainText('Hermes ocupará unos 7,2 GB de la tarjeta gráfica mientras trabaje. Hay 10,9 GB libres.');
  // One stretch, the list and one scene, at a tenth of a scene each second, after ten minutes of others.
  await expect(roles).toContainText('Tardará alrededor de 13 min. Cuenta 10 min de otros trabajos que van antes.');
  await expect(roles.getByRole('radio')).toHaveCount(0);
  await roles.getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(roles.getByRole('button', { name: 'Volver a analizar' })).toBeVisible();
  // Once done it says nothing, unless it is going to be done again.
  await expect(roles.locator('.plan')).toHaveCount(0);
  await roles.getByRole('button', { name: 'Volver a analizar' }).click();
  await expect(roles).toContainText('Tardará alrededor de 13 min.');
  const again = page.waitForRequest((r) => r.url().includes('/api/text/c.') && r.method() === 'POST' && !r.url().endsWith('/at'));
  await roles.getByRole('button', { name: 'Volver a analizar' }).click();
  expect((await again).postDataJSON().how).toBeUndefined();
  expect(f.card!.paused).toBe(false);
});

test('si no cabe se elige, y se puede cambiar mientras espera', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 200, doing: 'voice', plans: { cast: { ...tight, ways: tight.ways.slice(0, 2) } } });
  const roles = await characters(page);
  await expect(roles).toContainText('no cabe junto a la voz');
  await expect(roles.getByRole('radio', { name: 'Por turnos con la voz' })).toBeChecked();
  await expect(roles).toContainText('El tiempo es aproximado');
  await roles.getByRole('radio', { name: 'Esperar a que haya sitio' }).click();
  f.turnError = null;
  f.turned = 0;
  f.doing = 'room';
  await roles.getByRole('button', { name: 'Analizar personajes' }).click();
  await expect(roles.getByRole('status')).toContainText('Esperando a que haya sitio en la tarjeta gráfica');
  const novel = () => Object.values(f.novels)[0] as unknown as { how: string };
  expect(novel().how).toBe('wait');
  await roles.getByRole('radio', { name: 'Por turnos con la voz' }).click();
  await expect.poll(() => novel().how).toBe('turn');
  Object.assign(f, { turned: 100, doing: 'working' });
  await expect(roles.getByRole('button', { name: 'Volver a analizar' })).toBeVisible();
});

test('para traducir se ofrece el modelo pequeño, con lo que tarda cada uno', async ({ page }) => {
  const f = await start(page, { turned: 1, turnDelay: 1200, left: 300, plans: { translate: tight } });
  let to = await turn(page);
  await expect(to.getByRole('radio', { name: 'Usar Iris' })).toBeChecked();
  await expect(to.getByRole('radio', { name: 'Usar Iris' })).toContainText('Ocupa 2,1 GB');
  await to.getByRole('radio', { name: 'Por turnos con la voz' }).click();
  await to.getByRole('button', { name: 'Traducir', exact: true }).click();
  await expect.poll(() => (Object.values(f.chores)[0] as unknown as { how?: string } | undefined)?.how).toBe('turn');
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Traducción' }).click();
  to = page.getByRole('dialog', { name: 'Traducir' });
  await expect(to.getByRole('status')).toContainText(/Traduciendo: \d+ % · Quedan 5 min/);
  // It is working: there is nothing to choose.
  await expect(to.getByRole('radio')).toHaveCount(0);
});

test('la descarga dice lo que tardará, y que está en pausa', async ({ page }) => {
  const f = await start(page, { card: { ...quiet, paused: true }, plans: { voice: { fits: true, ahead: 1200 } } });
  await page.getByRole('button', { name: 'Más opciones' }).click();
  await page.getByRole('menuitem', { name: 'Descargar audio' }).click();
  const down = page.getByRole('dialog', { name: 'Descargar audio' });
  await expect(down.locator('.plan')).toContainText('Tardará alrededor de 20 min.');
  await expect(down.locator('.plan')).toContainText('Empezará cuando los reanude');
  expect(f.orders).toEqual({});
});
