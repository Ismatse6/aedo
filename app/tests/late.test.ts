import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { changeLate, getLate, putSynced } from '../src/lib/db';
import { relinked } from '../src/lib/sync';

const waiting = () => changeLate('s', () => ({ p: { title: 'Uno', what: { notes: [{ id: 'n', text: 'algo', at: 5, open: true, shown: 9 }] } } }));
const note = async () => (await getLate('s')).p.what.notes![0];

test('al volver a enlazar, lo que esperaba de un libro borrado tampoco abre ninguna nota', async () => {
  await waiting();
  await putSynced({ id: 's', group: '', since: 0, at: 0, has: {} });
  // It never synced: there is nobody who may have closed it.
  await relinked('s');
  expect((await note()).open).toBe(true);
  await putSynced({ id: 's', group: '', since: 0, at: 0, has: {}, once: true });
  await relinked('s');
  expect(await note()).toMatchObject({ text: 'algo', open: undefined, shown: 0 });
});
