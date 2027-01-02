import { mayAsk } from './catalog';
import { addDoc, getContent, getCover, getFile, putFile } from './db';
import { update } from './enrich';
import { t } from './i18n';
import { keepSafe, library, newId, toast } from './library';
import { dropBook, getBookPart, getBooks, getBookText, putBook, putBookPart, ServerError, turnBook } from './server';
import { activeServer, settings } from './settings';
import { refreshServer, status } from './speech';
import { Store } from './store';
import type { DocMeta, ServerConfig, SharedBook } from './types';

/**
 * Books that the server keeps for everyone linked to it. Whoever opens one gets its text, and from then on it is
 * one more document of theirs: with their own place, their own voice and their own downloads.
 */
export const shelf = new Store<{
  /** The server these books are on. */
  server: string;
  state: 'none' | 'loading' | 'ready' | 'failed';
  books: SharedBook[];
  /** What is being uploaded, and how many there are in this round. */
  sending: { title: string; n: number; of: number } | null;
}>({ server: '', state: 'none', books: [], sending: null });

/** The server in use, when it can keep books. */
export const shelfServer = (s = settings.get()): ServerConfig | null => {
  const a = activeServer(s);
  return a?.kind === 'aedo' && a.library ? a : null;
};
/** Where something has to be uploaded, and whether it is only for me there. */
export type Going = Pick<DocMeta, 'share' | 'shareMine'>;
export const going = (s: ServerConfig, mine: boolean): Going => ({ share: s.id, shareMine: mine || undefined });
/** The server that what is added now also goes to. */
export const shareTo = (): Going | undefined => {
  const s = settings.get().autoShare && shelfServer();
  return s && !s.noUpload ? going(s, settings.get().shareMine) : undefined;
};
/** No longer to be uploaded. What was going to be only mine is not shown to the family either. */
const staying = (d: DocMeta): Partial<DocMeta> => ({ share: undefined, shareMine: undefined, ...(d.shareMine && { hidden: true }) });
/** There is someone to hide it from. Whoever had chosen it keeps the choice in sight. */
export const mayHide = (x = settings.get()) => {
  const s = shelfServer(x);
  return !!s && (x.shareMine || (!!s.private && s.use === 'family' && !!s.me));
};

/** What the list depends on: the books, and who I am. */
const stamp = () => {
  const i = status.get().info;
  return i?.library ? `${i.library.rev} ${i.family?.me?.id ?? ''}${i.family?.me?.sure ?? ''}` : '';
};
let rev = '';
let asking = false;
let again = false;
export async function loadShelf(force = false): Promise<void> {
  const s = shelfServer();
  if (!s) return void (shelf.get().state !== 'none' && shelf.set({ server: '', state: 'none', books: [] }));
  if (shelf.get().server !== s.id) {
    rev = '';
    shelf.set({ server: s.id, state: 'loading', books: [] });
  }
  if (asking) return void (again ||= force);
  if (!force && rev && rev === stamp()) return;
  asking = true;
  again = false;
  const me = stamp().split(' ')[1] ?? '';
  const before = library.get().docs.filter((d) => d.shared?.server === s.id);
  try {
    const r = await getBooks(s);
    if (shelf.get().server !== s.id) return;
    // First the documents: what the family sees of them is looked at as soon as the list changes.
    await settle(before, r.books);
    if (shelf.get().server !== s.id) return;
    rev = `${r.rev} ${me}`;
    shelf.set({ state: 'ready', books: r.books });
  } catch {
    if (shelf.get().server === s.id && shelf.get().state !== 'ready') shelf.set({ state: 'failed' });
  } finally {
    asking = false;
    if (again || (shelfServer() && shelfServer()!.id !== s.id)) void loadShelf(again);
  }
}

/** Which book it is. Its name changes when it is hidden or shown, perhaps from another device of mine. */
const at = (x: NonNullable<DocMeta['shared']>, books: SharedBook[]) =>
  books.find((b) => b.id === x.id) ?? books.find((b) => b.private && b.twin === x.id) ?? (x.twin ? books.find((b) => b.mine && b.id === x.twin) : undefined);

/** My documents learn what has become of theirs. Those that have changed in the meantime wait for the next time. */
async function settle(docs: DocMeta[], books: SharedBook[]) {
  for (const { id, shared } of docs) {
    if (library.get().docs.find((d) => d.id === id)?.shared !== shared || !shared) continue;
    const b = at(shared, books);
    if (b && (b.id !== shared.id || !!b.private !== !!shared.private || b.twin !== shared.twin)) await patch(id, { shared: placeOf(shared.server, b) });
    // It was only mine and is no longer there. The family still has no reason to know about it.
    else if (!b && shared.private) await patch(id, { shared: undefined, hidden: true });
  }
}
const placeOf = (server: string, b: Pick<SharedBook, 'id' | 'private' | 'twin'>): DocMeta['shared'] => ({ server, id: b.id, ...(b.private && { private: true, twin: b.twin }) });

/** Mine, if I already have it: because I opened it, uploaded it or added the same file on my own. */
export const mineOf = (b: SharedBook, docs = library.get().docs, server = shelf.get().server) =>
  docs.find((d) => d.shared?.id === b.id && d.shared.server === server) ?? docs.find((d) => !d.waiting && !!d.file && d.file === b.file);
/** The book of the server that a document of mine is. */
export const bookOf = (d: DocMeta, s = shelf.get()) => (d.shared?.server === s.server ? at(d.shared, s.books) : s.books.find((b) => !!d.file && d.file === b.file));
/** It is only mine on a server, or is going to be: nobody has to know that I have it. */
export const isPrivate = (d: DocMeta, s = shelf.get()) =>
  !!d.shared?.private || !!d.shareMine || s.books.some((b) => b.private && (b.id === d.shared?.id || (!!b.twin && b.twin === d.shared?.id) || (!!d.file && d.file === b.file)));

/** The family may know that I have it: only books, and never those the person keeps to themselves. */
export const visible = (d: DocMeta) => d.form === 'book' && !d.waiting && !d.hidden && !isPrivate(d);

const patch = (id: string, change: Partial<DocMeta>) => update(id, () => change);

// Taking one

const taking = new Map<string, Promise<string>>();

/** Leaves a book of the server in my library and says which document it is. */
export function take(b: SharedBook): Promise<string> {
  const mine = mineOf(b);
  if (mine) return Promise.resolve(mine.id);
  const now = taking.get(b.id);
  if (now) return now;
  const s = shelfServer()!;
  const job = (async () => {
    const [chapters, cover] = await Promise.all([getBookText(s, b.id), b.cover ? getBookPart(s, b.id, 'cover').catch(() => undefined) : undefined]);
    const { id: _, by: _b, added: _a, size: _s, cover: _c, mine: _m, private: _p, twin: _t, original, ...card } = b;
    const meta: DocMeta = { ...card, id: newId(), addedAt: Date.now(), position: { chapter: 0, segment: 0 }, progress: 0, hasOriginal: original, shared: placeOf(s.id, b), ...(chapters.some((c) => c.blocks.some((x) => x.foot || x.apart)) && { noted: true }) };
    await addDoc(meta, { id: meta.id, chapters }, undefined, cover);
    library.set((l) => ({ docs: [...l.docs, meta] }));
    keepSafe();
    return meta.id;
  })().finally(() => taking.delete(b.id));
  taking.set(b.id, job);
  return job;
}

/** Without keeping it here. */
export async function borrow(d: DocMeta, signal?: AbortSignal): Promise<Blob> {
  const s = settings.get().servers.find((x) => x.id === d.shared?.server);
  if (!s) throw new ServerError('unreachable');
  return getBookPart(s, d.shared!.id, 'original', signal);
}

/** The printed pages. Those of a book of the server stay there until they are asked for. */
export async function originalOf(d: DocMeta, signal?: AbortSignal): Promise<ArrayBuffer> {
  const f = await getFile(d.id);
  if (f) return f.data;
  const b = await borrow(d, signal);
  // Without room to keep it, at least it is seen.
  return putFile(d.id, b).catch(() => b.arrayBuffer());
}

// Uploading

const CARD = ['title', 'author', 'kind', 'lang', 'form', 'year', 'publisher', 'isbn', 'genres', 'pages', 'work', 'looked', 'named', 'own', 'source', 'file'] as const;
/** How long a book waits for the catalogue to say its author and bring its cover. */
const PATIENCE = 40000;

async function send(d: DocMeta, s: ServerConfig) {
  const [content, file, cover] = await Promise.all([getContent(d.id), d.hasOriginal ? originalOf(d).catch(() => undefined) : undefined, getCover(d.id)]);
  if (!content) return;
  const parts = { ...(cover && { cover: new Blob([cover.data], { type: cover.mime }) }), ...(file && { original: new Blob([file], { type: 'application/pdf' }) }) } as Record<string, Blob>;
  const card = Object.fromEntries(CARD.map((k) => [k, d[k]]));
  const mine = !!d.shareMine;
  const r = await putBook(s, { card, chapters: content.chapters, parts: Object.keys(parts), ...(mine && { private: true }) });
  for (const p of r.missing) if (parts[p]) await putBookPart(s, r.id, p, parts[p]);
  await patch(d.id, { share: undefined, shareMine: undefined, shared: { server: s.id, id: r.id, ...(mine && { private: true }) } });
  // The next one already knows how many are left, without asking for everything again.
  const { info } = status.get();
  if (info?.library?.upload && r.left !== undefined) status.set({ info: { ...info, library: { ...info.library, upload: { ...info.library.upload, left: r.left } } } });
}

/** Its notes have been recovered here: the copy of the server, if it has none, takes them too. */
export async function renew(id: string) {
  const d = library.get().docs.find((x) => x.id === id);
  const s = shelfServer();
  if (!d?.shared || !s || s.id !== d.shared.server || !bookOf(d)) return;
  const content = await getContent(id);
  if (!content?.chapters.some((c) => c.blocks.some((b) => b.foot))) return;
  await putBook(s, { card: Object.fromEntries(CARD.map((k) => [k, d[k]])), chapters: content.chapters, parts: [], ...(d.shared.private && { private: true }) }).catch(() => {});
}

/** Marks documents to be uploaded. If the server is not there, they go when it comes back. */
export async function share(ids: string[], mine = false) {
  const s = shelfServer();
  if (!s) return;
  for (const id of ids) await patch(id, going(s, mine));
  if (status.get().state === 'offline') toast(t('shareLater', { s: s.name }));
  told = 0;
  void sendAll();
}
export const stopSharing = async () => {
  for (const d of library.get().docs.filter((x) => x.share)) await patch(d.id, staying(d));
};

/** The books that wait for tomorrow, the last time it was said. */
let told = 0;
let sending = false;
let later: ReturnType<typeof setTimeout> | undefined;

/** Uploads one by one everything that is marked. What does not get there goes on the next time. */
export async function sendAll(): Promise<void> {
  clearTimeout(later);
  if (sending) return;
  sending = true;
  let done = 0;
  let last = '';
  try {
    for (;;) {
      const s = shelfServer();
      if (!s || status.get().state !== 'online') break;
      const left = library.get().docs.filter((d) => d.share === s.id && !d.waiting);
      if (left.length && s.noUpload) {
        await stopSharing();
        toast(t('uploadNo', { s: s.name }), 'error');
        break;
      }
      const { upload } = status.get().info?.library ?? {};
      if (left.length && upload?.left === 0) {
        // They keep their turn, and go by themselves when the day changes or the limit does.
        if (told !== left.length) toast(t(left.length > 1 ? 'uploadTomorrowN' : 'uploadTomorrow', { n: left.length, m: upload.day!, t: left[0].title }));
        told = left.length;
        break;
      }
      const patient = (d: DocMeta) => d.form === 'book' && !d.looked && mayAsk() && Date.now() - d.addedAt < PATIENCE;
      const d = left.find((x) => !patient(x));
      if (!d) {
        if (left.length) later = setTimeout(() => void sendAll(), 3000);
        break;
      }
      if (d.shareMine && !status.get().info?.library?.private) {
        // An older server would show it to everyone.
        await patch(d.id, staying(d));
        toast(t('shareNoHide', { t: d.title, s: s.name }), 'error');
        continue;
      }
      shelf.set({ sending: { title: d.title, n: done + 1, of: done + left.length } });
      try {
        await send(d, s);
        done++;
        last = d.title;
        // Deleted or gone wrong while it was being read: it is not tried again and again.
        if (library.get().docs.some((x) => x.id === d.id && x.share)) await patch(d.id, staying(d));
      } catch (e) {
        if (e instanceof ServerError && e.problem !== 'failed') {
          // The network, not the book. It goes on when the server is back.
          if (e.problem !== 'auth') later = setTimeout(() => void sendAll(), 20000);
          break;
        }
        if (!(e instanceof ServerError)) console.error(e);
        if (e instanceof ServerError && e.status === 507) {
          await refreshServer();
          // Another device of mine had used what was left for today: they wait.
          if (status.get().info?.library?.upload?.left === 0) continue;
          // There is no room: neither for this one nor for the others.
          await stopSharing();
          toast(t(left.length > 1 ? 'shareFullN' : 'shareFull', { n: left.length, t: d.title, d: e.detail }), 'error');
          break;
        }
        await patch(d.id, staying(d));
        toast(t('shareFailed', { t: d.title, d: e instanceof ServerError ? e.detail : '' }), 'error');
      }
    }
  } finally {
    sending = false;
    shelf.set({ sending: null });
  }
  if (!done) return;
  await loadShelf(true);
  const name = shelfServer()?.name ?? '';
  toast(done === 1 ? t('sharedOne', { t: last, s: name }) : t('sharedN', { n: done, s: name }));
}

/** Whoever uploaded it, or the administrator of the server. */
export const mayUnshare = (b: SharedBook, info = status.get().info) => b.mine !== false || !!info?.owner;

/** Takes a book off the server. Whoever has opened it keeps it. */
export async function unshare(b: Pick<SharedBook, 'id' | 'private'>) {
  const s = shelfServer();
  if (!s) return;
  await dropBook(s, b.id).catch((e) => {
    // Someone else did it first.
    if (!(e instanceof ServerError && e.status === 404)) throw e;
  });
  // It was only mine, and so it goes on being.
  for (const d of library.get().docs) if (b.private && d.shared?.id === b.id) await patch(d.id, { shared: undefined, hidden: true });
  shelf.set((x) => ({ books: x.books.filter((y) => y.id !== b.id) }));
}

/** Shows to everyone a book of mine that is on the server, or keeps it for me. */
export async function turn(b: SharedBook, mine: boolean) {
  const s = shelfServer();
  if (!s) return;
  await turnBook(s, b.id, mine);
  await loadShelf(true);
}

export function startShelf() {
  const look = () => {
    if (status.get().state !== 'online') return;
    void loadShelf();
    void sendAll();
  };
  look();
  status.subscribe(look);
}
