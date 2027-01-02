import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import { genreName } from '../src/lib/i18n';
import { known, open, pack, restore } from '../src/lib/backup';
import { openDB } from 'idb';
import { addDoc, allDocs, allNotes, allTexts, deleteDoc, deleteNotes, getContent, getCover, getFile, putNotes, putTexts } from '../src/lib/db';
import { update } from '../src/lib/enrich';
import { library } from '../src/lib/library';
import { notes } from '../src/lib/notes';
import { DEFAULTS, settings } from '../src/lib/settings';
import type { DocContent, DocMeta, Note } from '../src/lib/types';
import { ZipWriter } from '../src/lib/zip';

const content = (id: string, words = 'Canta, oh diosa'): DocContent => ({ id, chapters: [{ title: 'Uno', blocks: Array.from({ length: 30 }, (_, i) => ({ type: 'p' as const, text: `${words}, la cólera número ${i}.` })) }] });
const meta = (id: string, o: Partial<DocMeta> = {}): DocMeta => ({ id, title: id, kind: 'text', lang: 'es', addedAt: 1, chars: 900, chapterOffsets: [0], position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: false, ...o });
const note = (o: Partial<Note>): Note => ({ id: 'n', doc: 'a', text: 'algo', at: 5, ...o });
const never = new AbortController().signal;
const nothing = () => {};

async function put(d: DocMeta, c = content(d.id), file?: Blob, cover?: Blob) {
  await addDoc(d, c, file, cover);
  library.set((l) => ({ docs: [...l.docs, d] }));
}
const jot = async (...list: Note[]) => {
  await putNotes(list);
  notes.set((s) => ({ list: [...s.list, ...list] }));
};
/** As one that is still to be read. */
async function deleteContent(id: string) {
  const d = await openDB('aedo');
  await d.delete('content', id);
  d.close();
}
async function empty() {
  // What the test before this one left going on.
  await new Promise((r) => setTimeout(r, 30));
  for (const d of await allDocs()) await deleteDoc(d.id);
  await deleteNotes((await allNotes()).map((n) => n.id));
  library.set({ docs: [], loaded: true });
  notes.set({ list: [] });
  settings.set(DEFAULTS);
}
vi.stubGlobal('__APP_VERSION__', '0.0.0');
beforeEach(empty);
const back = async (b: Blob, all = false) => restore(await open(b), all, never, nothing);

test('una biblioteca vuelve entera a un dispositivo vacío', async () => {
  settings.set({ fontSize: 27, servers: [{ id: 's', name: 'Torre', kind: 'aedo', url: 'http://torre', token: 'SECRETO', addedAt: 1 }] as never });
  await put(meta('a', { title: 'La Ilíada', kind: 'pdf', hasOriginal: true, progress: 0.4, position: { chapter: 0, segment: 12 }, stop: { chapter: 0, block: 12, from: 0, at: 9 }, marks: [{ id: 'm', chapter: 0, block: 3, from: 0, at: 4 }], tags: ['clásicos'], shared: { server: 's', id: 'x' }, share: 's' }), undefined, new Blob(['%PDF'], { type: 'application/pdf' }), new Blob(['foto'], { type: 'image/png' }));
  await put(meta('b'), content('b', 'Háblame, musa'));
  await jot(note({ id: 'n1', text: 'solo mía' }));
  await putTexts('a', 'en', [[0, 0, 'Sing, goddess']]);
  const { file: b } = await pack(never, nothing);
  await empty();
  const o = await open(b);
  expect([o.docs.length, o.notes.length]).toEqual([2, 1]);
  for (const n of o.zip.names()) expect(new TextDecoder().decode(await o.zip.read(n))).not.toContain('SECRETO');
  expect(await restore(o, true, never, nothing)).toEqual({ added: 2, joined: 0, notes: 1, lost: 0, part: 0 });
  const d = library.get().docs.find((x) => x.id === 'a')!;
  expect(d).toMatchObject({ title: 'La Ilíada', progress: 0.4, position: { segment: 12 }, tags: ['clásicos'], hasOriginal: true });
  // The server it was on is not linked here.
  expect(d.shared).toBeUndefined();
  expect(d.share).toBeUndefined();
  expect((await getContent('a'))!.chapters).toEqual(content('a').chapters);
  expect([(await getCover('a'))!.mime, (await getFile('a'))!.data.byteLength]).toEqual(['image/png', 4]);
  expect((await allTexts('a'))[0].blocks).toEqual({ 0: 'Sing, goddess' });
  expect((await allNotes()).map((n) => n.text)).toEqual(['solo mía']);
  expect([settings.get().fontSize, settings.get().servers]).toEqual([27, []]);
});

test('sobre lo que ya hay no borra ni repite nada', async () => {
  await put(meta('a', { progress: 0.5, position: { chapter: 0, segment: 15 }, stop: { chapter: 0, block: 15, from: 0, at: 100 }, marks: [{ id: 'm', chapter: 0, block: 3, from: 0, at: 4 }] }));
  await jot(note({ id: 'n1', text: 'vieja' }), note({ id: 'n2', text: 'borrada después' }));
  const { file: b } = await pack(never, nothing);
  // Afterwards it went on here, one note was corrected and another one deleted.
  await update('a', () => ({ stop: { chapter: 0, block: 20, from: 0, at: 200 }, position: { chapter: 0, segment: 20 }, progress: 0.7, gone: { n2: 300 }, marks: [] }));
  await deleteNotes(['n1', 'n2']);
  notes.set({ list: [] });
  await jot(note({ id: 'n1', text: 'corregida', edited: 50 }));
  await put(meta('c'), content('c', 'De antes'));
  for (let i = 0; i < 2; i++) expect(await back(b)).toMatchObject({ added: 0, joined: 1, lost: 0 });
  const d = library.get().docs.find((x) => x.id === 'a')!;
  expect(library.get().docs.map((x) => x.id)).toEqual(['a', 'c']);
  expect([d.position.segment, d.progress, d.marks!.length]).toEqual([20, 0.7, 1]);
  expect(notes.get().list.map((n) => n.text).sort()).toEqual(['borrada después', 'corregida']);
  expect(d.gone).toEqual({});
  expect(notes.get().list.find((n) => n.id === 'n2')!.edited).toBeGreaterThan(300);
});

test('reconoce el mismo libro añadido en otro dispositivo, y sigue por el punto más reciente', async () => {
  await put(meta('a', { progress: 0.5, position: { chapter: 0, segment: 15 }, stop: { chapter: 0, block: 15, from: 0, at: 100 } }));
  await jot(note({ id: 'n1' }));
  const { file: b } = await pack(never, nothing);
  await empty();
  await put(meta('z', { progress: 0.1, position: { chapter: 0, segment: 2 }, stop: { chapter: 0, block: 2, from: 0, at: 50 } }), content('z'));
  expect(await back(b)).toEqual({ added: 0, joined: 1, notes: 1, lost: 0, part: 0 });
  const [d] = library.get().docs;
  expect([d.id, d.position.segment, d.progress]).toEqual(['z', 15, 0.5]);
  expect(notes.get().list[0].doc).toBe('z');
});

test('uno que todavía no se había leído recibe su texto', async () => {
  await put(meta('a', { file: 'libro.epub|10', kind: 'epub' }));
  const { file: b } = await pack(never, nothing);
  await empty();
  await put(meta('w', { file: 'libro.epub|10', kind: 'epub', waiting: {} }));
  await back(b);
  expect(library.get().docs).toHaveLength(1);
  expect(library.get().docs[0].waiting).toBeUndefined();
  expect((await getContent('w'))!.chapters).toHaveLength(1);
});

test('un archivo cualquiera no entra, y de uno manipulado solo lo que se entiende', async () => {
  await expect(open(new Blob(['hola']))).rejects.toMatchObject({ problem: 'bad' });
  const made = async (index: object, files: Record<string, string> = {}) => {
    const z = new ZipWriter();
    await z.add('aedo.json', new TextEncoder().encode(JSON.stringify(index)));
    for (const [k, v] of Object.entries(files)) await z.add(k, new TextEncoder().encode(v));
    return z.end();
  };
  await expect(made({ app: 'otra', docs: [] }).then(open)).rejects.toMatchObject({ problem: 'bad' });
  await expect(made({ app: 'aedo', format: 99, docs: [] }).then(open)).rejects.toMatchObject({ problem: 'new' });
  const b = await made(
    { app: 'aedo', format: 1, at: 1, docs: [null, { id: 1 }, meta('a', { source: 'javascript:alert(1)', voice: { id: 3 } as never, marks: [{ id: 'm' } as never] }), meta('b')], notes: [null, { id: 'n' }, note({})], settings: { servers: [{ id: 'x' }], fontSize: 'enorme', rate: 1.5 } },
    { 'books/a.json': JSON.stringify(content('a').chapters), 'books/b.json': '[{"title":1}]' },
  );
  expect(await back(b, true)).toMatchObject({ added: 1, lost: 1, notes: 1 });
  const [d] = library.get().docs;
  expect([d.source, d.voice, d.marks]).toEqual([undefined, undefined, []]);
  // What it says of each paragraph is not believed either, nor places that are not in the text.
  const block = { type: 'p', text: 'Hola', talk: {}, was: 'x', lines: [null, { page: 1 }] };
  await back(await made({ app: 'aedo', format: 1, at: 'ayer', docs: [meta('c', { position: { chapter: 9, segment: 0 }, stop: { chapter: 9, block: 0, from: 0, at: 1 }, chapterOffsets: [] })], notes: [note({ id: 'x', doc: 'c', place: { chapter: 0, block: 7, from: 0, last: 7, to: 2 } })] }, { 'books/c.json': JSON.stringify([{ title: '', blocks: [block] }]) }));
  expect((await getContent('c'))!.chapters).toEqual([{ title: '', blocks: [{ type: 'p', text: 'Hola' }] }]);
  const c = library.get().docs.find((x) => x.id === 'c')!;
  expect([c.position.chapter, c.stop, c.chapterOffsets]).toEqual([0, undefined, [0]]);
  expect(notes.get().list.find((n) => n.id === 'x')!.place).toBeUndefined();
  expect([settings.get().servers, settings.get().fontSize, settings.get().rate]).toEqual([[], DEFAULTS.fontSize, 1.5]);
  expect(known({ onboarded: true, activeServer: 'x' })).toEqual({});
});

test('lo que solo veía uno en su servidor tampoco se enseña al recuperarlo', async () => {
  const s = { id: 's', name: 'Torre', kind: 'aedo', url: 'http://torre', token: 'x', addedAt: 1 };
  await put(meta('a', { shared: { server: 's', id: 'x', private: true } }));
  await put(meta('b', { shareMine: true, share: 's' }), content('b', 'Otra cosa'));
  await put(meta('c'), content('c', 'A la vista'));
  const { file } = await pack(never, nothing);
  await empty();
  await back(file);
  expect(library.get().docs.map((d) => [d.id, !!d.hidden])).toEqual([['a', true], ['b', true], ['c', false]]);
  // Where that server is, its link already says so.
  await empty();
  settings.set({ servers: [s] as never });
  await back(file);
  expect(library.get().docs[0]).toMatchObject({ shared: { server: 's', private: true } });
  expect(library.get().docs[0].hidden).toBeUndefined();
});

test('avisa de los PDF que no ha podido traer del servidor, y pone los que faltan aquí', async () => {
  await put(meta('a', { kind: 'pdf', hasOriginal: true, shared: { server: 's', id: 'x' } }));
  expect(await pack(never, nothing)).toMatchObject({ without: ['a'], left: [] });
  await empty();
  await put(meta('a', { kind: 'pdf', hasOriginal: true }), undefined, new Blob(['%PDF'], { type: 'application/pdf' }));
  const { file, without } = await pack(never, nothing);
  expect(without).toEqual([]);
  await empty();
  // The first time there was no room for it.
  await put(meta('a', { kind: 'pdf' }));
  await back(file);
  expect((await getFile('a'))!.data.byteLength).toBe(4);
  expect(library.get().docs[0].hasOriginal).toBe(true);
});

test('uno que esperaba a leerse no pierde lo que se le había puesto', async () => {
  await put(meta('a', { title: 'De la copia', file: 'libro.epub|10', kind: 'epub', tags: ['uno'] }));
  const { file } = await pack(never, nothing);
  await empty();
  await put(meta('w', { title: 'El mío', own: ['title'], tags: ['dos'], favorite: true, hidden: true, addedAt: 7, file: 'libro.epub|10', kind: 'epub', waiting: {} }));
  await back(file);
  expect(library.get().docs).toMatchObject([{ id: 'w', title: 'El mío', own: ['title'], tags: ['dos', 'uno'], favorite: true, hidden: true, addedAt: 7 }]);
});

test('dos copias del mismo texto en el archivo son un solo libro, con sus dos notas', async () => {
  await put(meta('a'));
  await put(meta('b', { title: 'El mismo' }), content('b'));
  await jot(note({ id: 'n1', place: { chapter: 0, block: 2, from: 0, last: 2, to: 5 } }), note({ id: 'n2', doc: 'b', place: { chapter: 0, block: 4, from: 0, last: 4, to: 5 } }));
  const { file } = await pack(never, nothing);
  await empty();
  expect(await back(file)).toEqual({ added: 1, joined: 1, notes: 2, lost: 0, part: 0 });
  expect(library.get().docs[0].parts).toEqual([30]);
  expect(notes.get().list.map((n) => [n.doc, n.place!.block])).toEqual([['a', 2], ['a', 4]]);
});

test('una nota abierta que se borró vuelve, pero cerrada', async () => {
  await put(meta('a'));
  await jot(note({ open: true }));
  const { file } = await pack(never, nothing);
  await deleteNotes(['n']);
  notes.set({ list: [] });
  await update('a', () => ({ gone: { n: 90 } }));
  await back(file);
  expect(notes.get().list).toMatchObject([{ text: 'algo', open: undefined }]);
  expect(notes.get().list[0].shown).toBeGreaterThan(90);
});

test('los ajustes manipulados no rompen la app', () => {
  const bad = { look: 3, looks: [{ id: 'x', light: {} }, { id: 'y', light: { bg: 'url(x)' } }, null, { id: 'z', name: 'Bueno', light: { bg: '#ffffff', ink: '#111111', accent: '#222222' } }], theme: 'x', onResume: 'nunca', fontSize: 1e9, library: { group: {}, sort: 'title', tips: false }, voices: { es: { id: 3 }, en: null }, autoScroll: false, toString: 'x' };
  expect(known(bad)).toEqual({ looks: [{ id: 'z', name: 'Bueno', light: { bg: '#ffffff', ink: '#111111', accent: '#222222' } }], fontSize: 34, library: { sort: 'title', tips: false }, voices: {}, autoScroll: false });
  expect(known(DEFAULTS)).toMatchObject({ uiLang: 'en', look: 'aedo', onResume: 'back', library: DEFAULTS.library });
});

test('se puede parar', async () => {
  await put(meta('a'));
  const c = new AbortController();
  c.abort();
  await expect(pack(c.signal, nothing)).rejects.toMatchObject({ name: 'AbortError' });
});

test('lo privado en uno de los dos sitios sigue siendo privado', async () => {
  const s = { id: 's', name: 'Torre', kind: 'aedo', url: 'http://torre', token: 'x', addedAt: 1 };
  settings.set({ servers: [s] as never });
  await put(meta('a', { hidden: true }));
  await put(meta('b', { shared: { server: 's', id: 'x', private: true } }), content('b', 'Otra cosa'));
  await put(meta('c'), content('c', 'A la vista'));
  const { file } = await pack(never, nothing);
  await empty();
  settings.set({ servers: [s] as never });
  await put(meta('p'));
  await put(meta('q'), content('q', 'Otra cosa'));
  await put(meta('r', { hidden: true }), content('r', 'A la vista'));
  await back(file);
  expect(library.get().docs.map((d) => [d.id, !!d.hidden])).toEqual([['p', true], ['q', true], ['r', true]]);
});

test('recuperar una copia no abre ninguna nota a los demás', async () => {
  await put(meta('a'));
  await jot(note({ id: 'n1', open: true, shown: 900 }), note({ id: 'n2', open: true, shown: 20 }), note({ id: 'n3', open: true, shown: 20 }));
  const { file } = await pack(never, nothing);
  await deleteNotes(['n1', 'n2', 'n3']);
  notes.set({ list: [] });
  // One was closed here, another one is still open and the third one is not here.
  await jot(note({ id: 'n1', text: 'mía', edited: 50 }), note({ id: 'n2', open: true, shown: 20 }));
  await back(file);
  expect(notes.get().list.map((n) => [n.id, n.text, !!n.open]).sort()).toEqual([['n1', 'mía', false], ['n2', 'algo', true], ['n3', 'algo', false]]);
  // On another device of theirs that syncs, it may be open: what is said there is what counts.
  expect(notes.get().list.find((n) => n.id === 'n3')!.shown).toBe(0);
});

test('lo que se está añadiendo va como está en ese momento, y se dice lo que falta', async () => {
  await put(meta('a', { file: 'a.epub|1' }));
  await put(meta('b', { title: 'Sin archivo', waiting: { path: '/no/está.epub' } }), content('b'));
  await deleteContent('b');
  // The list still says that it has to be read, and it has already been.
  library.set((l) => ({ docs: l.docs.map((d) => (d.id === 'a' ? { ...d, waiting: {} } : d)) }));
  const { file, left } = await pack(never, nothing);
  expect(left).toEqual(['Sin archivo']);
  expect((await open(file)).docs.map((d) => [d.id, d.waiting])).toEqual([['a', undefined]]);
});

test('lo que no es un número de verdad, una fecha o un género no entra', async () => {
  const z = new ZipWriter();
  const d = meta('a', { genres: ['__proto__', 'novel'], openedAt: 1e300, year: 1e9, stop: { chapter: 0, block: 1.5, from: 0, at: 5 }, last: { chapter: 0, block: 1, from: 9999, at: 5 }, marks: [{ id: 'm', chapter: 0, block: 1, from: 2, at: 1e300 }, { id: 'k', chapter: 0, block: 1, from: 2, at: 3 }] });
  await z.add('aedo.json', new TextEncoder().encode(JSON.stringify({ app: 'aedo', format: 1, at: 1e300, docs: [d, meta('b', { position: { chapter: 0, segment: 0.5 } }), meta('c', { addedAt: 1e300 })], notes: [note({ at: 1e300 })], settings: {} })));
  await z.add('books/a.json', new TextEncoder().encode(JSON.stringify(content('a').chapters)));
  const o = await open(z.end());
  expect([o.at, o.docs.length, o.notes.length]).toEqual([0, 1, 0]);
  await restore(o, false, never, nothing);
  const [x] = library.get().docs;
  expect([x.genres, x.openedAt, x.year, x.stop, x.last, x.marks!.map((m) => m.id)]).toEqual([['novel'], undefined, undefined, undefined, undefined, ['k']]);
  expect(genreName('__proto__')).toBe('__proto__');
});

test('se puede parar también mientras llega un PDF del servidor', async () => {
  settings.set({ servers: [{ id: 's', name: 'Torre', kind: 'aedo', url: 'http://torre', addedAt: 1 }] as never });
  await put(meta('a', { kind: 'pdf', hasOriginal: true, shared: { server: 's', id: 'x' } }));
  const c = new AbortController();
  vi.stubGlobal('fetch', async (_: string, o: RequestInit) => new Response(new ReadableStream({
    start(s) {
      o.signal!.addEventListener('abort', () => s.error(new DOMException('aborted', 'AbortError')));
      setTimeout(() => c.abort(), 20);
    },
  })));
  await expect(pack(c.signal, nothing)).rejects.toMatchObject({ name: 'AbortError' });
  vi.unstubAllGlobals();
  vi.stubGlobal('__APP_VERSION__', '0.0.0');
});

test('un texto que era solo para uno no se enseña por caer en una nota abierta', async () => {
  await put(meta('a'));
  await jot(note({ text: 'lo escrito en privado', edited: 50 }));
  const { file } = await pack(never, nothing);
  await deleteNotes(['n']);
  notes.set({ list: [] });
  await jot(note({ open: true, shown: 900 }));
  await back(file);
  expect(notes.get().list).toMatchObject([{ text: 'lo escrito en privado', open: undefined }]);
  expect(notes.get().list[0].shown).toBe(900);
});

test('los sitios de una traducción vuelven, y los que no existen no', async () => {
  const at = { chapter: 0, block: 3, from: 9999, lang: 'en', part: 0.6 };
  const far = Number.MAX_SAFE_INTEGER;
  await put(meta('a', { marks: [{ ...at, id: 'm', at: 4 }] }));
  await jot(note({ id: 'n1', place: { ...at, last: 3, to: 10000, partTo: 0.7 } }), note({ id: 'n2', place: { chapter: 0, block: far, from: 0, last: far, to: 1 } }));
  const { file } = await pack(never, nothing);
  await empty();
  await back(file);
  expect(library.get().docs[0].marks).toMatchObject([at]);
  expect(notes.get().list.find((n) => n.id === 'n1')!.place).toMatchObject({ ...at, partTo: 0.7 });
  expect(notes.get().list.find((n) => n.id === 'n2')!.place).toBeUndefined();
  // The same book with another text, where they could not be looked for either.
  await empty();
  await put(meta('a'), content('a', 'Otra versión'));
  await back(file);
  expect(notes.get().list.find((n) => n.id === 'n2')!.place).toBeUndefined();
});

test('lo que se borró en otra copia del mismo libro también vuelve con otra fecha', async () => {
  await put(meta('a', { marks: [{ id: 'm', chapter: 0, block: 3, from: 0, at: 4 }] }));
  await jot(note({}));
  const { file } = await pack(never, nothing);
  await empty();
  await put(meta('a'));
  await put(meta('b', { openedAt: 9, gone: { n: 90, m: 90 } }), content('b'));
  await back(file);
  expect(notes.get().list[0].edited).toBeGreaterThan(90);
  expect(library.get().docs.flatMap((d) => d.marks ?? []).map((m) => [m.id === 'm', m.block])).toEqual([[false, 3]]);
});

test('lo que ya no se puede leer aquí no impide guardar lo demás', async () => {
  const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
  await put(meta('a', { title: 'Sin texto' }));
  await put(meta('b', { title: 'Sin páginas', kind: 'pdf', hasOriginal: true }), content('b', 'Otra cosa'), pdf);
  await put(meta('c'), content('c', 'Entero'));
  const get = IDBObjectStore.prototype.get;
  const bad = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, k) {
    if (`${this.name}:${String(k)}` === 'content:a' || `${this.name}:${String(k)}` === 'files:b') throw new DOMException('no se puede leer', 'DataError');
    return get.call(this, k);
  });
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { file, left, without } = await pack(never, nothing);
  bad.mockRestore();
  quiet.mockRestore();
  expect([left, without]).toEqual([['Sin texto'], ['Sin páginas']]);
  await empty();
  expect(await back(file)).toMatchObject({ added: 2, lost: 0, part: 0 });
});

test('dice qué libros vuelven sin algo que estaba dañado', async () => {
  await put(meta('a'));
  await putTexts('a', 'en', [[0, 0, 'Sing, goddess']]);
  const { file } = await pack(never, nothing);
  await empty();
  const b = new Uint8Array(await file.arrayBuffer());
  const at = new TextDecoder('latin1').decode(b).indexOf('translations/a.json') + 'translations/a.json'.length;
  b[at + 5] ^= 0xff;
  expect(await back(new Blob([b]))).toMatchObject({ added: 1, lost: 0, part: 1 });
  expect((await getContent('a'))!.chapters[0].blocks).toHaveLength(30);
});

test('el que esperaba a leerse y se quedó sin su archivo lo recibe de la copia', async () => {
  const epub = new Blob(['PK'], { type: 'application/epub+zip' });
  await put(meta('a', { kind: 'epub', file: 'a.epub|2', waiting: {}, hidden: true }), undefined, epub);
  await deleteContent('a');
  const { file } = await pack(never, nothing);
  await empty();
  await put(meta('a', { kind: 'epub', file: 'a.epub|2', waiting: { path: '/no/está.epub', why: 'gone' } }));
  await deleteContent('a');
  expect(await back(file)).toMatchObject({ joined: 1, lost: 0 });
  expect((await getFile('a'))!.data.byteLength).toBe(2);
  expect(library.get().docs[0].waiting!.path).toBeUndefined();
  // And what was not shown to anyone is still not shown.
  expect(library.get().docs[0].hidden).toBe(true);
});

test('el que iba a ser privado en otro servidor sigue sin enseñarse', async () => {
  settings.set({ servers: [{ id: 's', name: 'Torre', kind: 'aedo', url: 'http://torre', token: 'x', addedAt: 1 }] as never });
  await put(meta('a', { shared: { server: 's', id: 'x' }, share: 'otro', shareMine: true }));
  const { file } = await pack(never, nothing);
  const servers = settings.get().servers;
  await empty();
  settings.set({ servers });
  await back(file);
  expect(library.get().docs[0].hidden).toBe(true);
});

test('el texto que se estropeó aquí vuelve de la copia, y lo que se hizo después se queda', async () => {
  const parts = [30];
  await put(meta('a', { stop: { chapter: 0, block: 5, from: 0, at: 9 }, parts }));
  const { file } = await pack(never, nothing);
  await deleteContent('a');
  await update('a', () => ({ favorite: true, stop: { chapter: 0, block: 7, from: 0, at: 90 } }));
  expect(await back(file)).toMatchObject({ added: 0, joined: 1, lost: 0 });
  expect((await getContent('a'))!.chapters[0].blocks).toHaveLength(30);
  expect(library.get().docs[0]).toMatchObject({ favorite: true, stop: { block: 7 } });
});

test('las notas a pie de página van en la copia, y completan un libro que no las tenía', async () => {
  const c = content('a');
  const noted = { ...c, chapters: [{ ...c.chapters[0], blocks: c.chapters[0].blocks.map((b, i) => (i === 3 ? { ...b, foot: [{ at: 5, text: 'Una nota.', mark: 1 }] } : i === 29 ? { ...b, apart: true } : b)) }] };
  const spot = { chapter: 0, block: 3, from: 1000042, after: 20, lang: 'en', part: 25001.05 };
  await put(meta('a', { noted: true, feet: 'same', form: 'book', spot }), noted);
  settings.set({ footBooks: 'off', footVoices: { es: 'kokoro|em_alex' } });
  const { file: b } = await pack(never, nothing);
  await empty();
  await back(b, true);
  expect((await getContent('a'))!.chapters).toEqual(noted.chapters);
  expect(library.get().docs[0]).toMatchObject({ noted: true, feet: 'same', spot });
  expect(settings.get()).toMatchObject({ footBooks: 'off', footVoices: { es: 'kokoro|em_alex' } });
  await empty();
  await put(meta('b', { form: 'book', position: { chapter: 0, segment: 9 } }), { ...c, id: 'b' });
  await back(b);
  // The first time, the one here does not know its print yet.
  expect((await getContent('b'))!.chapters[0].blocks[3].foot).toEqual([{ at: 5, text: 'Una nota.', mark: 1 }]);
  expect(library.get().docs).toHaveLength(1);
});
