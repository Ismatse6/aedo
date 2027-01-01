import 'fake-indexeddb/auto';
import { expect, test, vi } from 'vitest';
import { analyse, casting } from '../src/lib/casting';
import { addDoc, getCast } from '../src/lib/db';
import { library } from '../src/lib/library';
import { collectText } from '../src/lib/server';
import { settings } from '../src/lib/settings';
import { status } from '../src/lib/speech';
import type { DocContent, DocMeta, ServerConfig, ServerInfo } from '../src/lib/types';

const server = { kind: 'aedo', id: 's', url: 'http://localhost' } as ServerConfig;
const book = (id: string) => ({ id, lang: 'es', title: 'Novela', position: { chapter: 0, segment: 0 } }) as DocMeta;
const content = (id: string) => ({ id, chapters: [{ title: '', blocks: [{ type: 'p', text: '—Hola.' }, { type: 'p', text: '—Adiós.' }] }] }) as unknown as DocContent;
const person = { name: 'Ana', id: 0, others: [], gender: 'f', age: 1, about: '' };

test('servers from before, and from later, are understood', async () => {
  const say = (x: object) => vi.stubGlobal('fetch', async () => Response.json({ tag: 'a', done: 1, total: 9, next: 0, over: false, error: null, items: [], ...x }));
  say({ waits: true });
  expect(await collectText(server, 'a', 0, '')).toMatchObject({ state: 'voice', mark: '' });
  say({ waits: false });
  expect(await collectText(server, 'a', 0, '')).toMatchObject({ state: 'working' });
  say({ state: 'dreaming', mark: 'x' });
  expect(await collectText(server, 'a', 0, '')).toMatchObject({ state: 'working', mark: 'x' });
});

test('what was chosen for the graphics card is kept when the characters arrive', async () => {
  settings.set({ servers: [server] });
  status.set({ id: 's', state: 'online', info: { cast: true } as ServerInfo });
  library.set({ docs: [book('y')] });
  await addDoc(book('y'), content('y'));
  let tag = '';
  vi.stubGlobal('fetch', async (url: string, o: RequestInit) => {
    if (o.method === 'DELETE') return Response.json({});
    if (o.method === 'POST') {
      const order = JSON.parse(o.body as string) as { tag?: string; how?: string };
      if (!order.tag) return Response.json({}, { status: 404 });
      tag = order.tag;
      expect(order.how).toBe('wait');
      return Response.json({ total: 1 });
    }
    if (!tag) return Response.json({}, { status: 404 });
    if (url.includes('/1?')) return new Promise(() => {});
    return Response.json({ tag, done: 7, total: 10, next: 1, over: false, state: 'working', mark: '7-working', error: null, items: [['people', [person], null]] });
  });
  void analyse(book('y'), false, 'wait');
  await vi.waitFor(() => expect(casting.get()['y:']?.state).toBe('sharing'));
  expect(await getCast('y:')).toMatchObject({ people: [person], how: 'wait' });
});
