import { expect, test, vi } from 'vitest';

const log: string[] = [];
const wait = () => new Promise((r) => setTimeout(r, 2));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, convertFileSrc: (x: string) => x },
  registerPlugin: () => ({
    append: async (o: { data: string; first: boolean }) => { await wait(); log.push(`${o.first ? 'first ' : ''}${atob(o.data)[0]}`); },
    save: async (o: { name: string }) => { await wait(); log.push(`save ${o.name}`); },
    drop: async () => { await wait(); log.push('drop'); },
  }),
}));
vi.stubGlobal('FileReader', class {
  result = '';
  onload = () => {};
  readAsDataURL(b: Blob) { void b.arrayBuffer().then((x) => { this.result = `data:;base64,${Buffer.from(x).toString('base64')}`; this.onload(); }); }
});

test('dos archivos a la vez en el móvil no se mezclan, ni aunque uno se pare', async () => {
  const { saveFile } = await import('../src/lib/native');
  const big = (c: string) => new Blob([c.repeat(800 * 1024)]);
  const a = saveFile(big('a'), 'a', () => { throw new Error('parado'); });
  const b = saveFile(big('b'), 'b');
  await expect(a).rejects.toThrow('parado');
  await b;
  expect(log).toEqual(['first a', 'drop', 'first b', 'b', 'save b']);
});
