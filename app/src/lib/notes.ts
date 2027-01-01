import { deleteNotes, getContent, putNotes } from './db';
import { t } from './i18n';
import { keepSafe, library, newId, toast } from './library';
import { getNotes, sendNotes, ServerError } from './server';
import { activeServer, settings } from './settings';
import { bookOf, isPrivate, shelf, visible } from './shared';
import { after, moment } from './sign';
import { Store } from './store';
import { update } from './enrich';
import type { DocContent, DocMeta, Note, ServerConfig, Stretch, TheirNote } from './types';

/**
 * What each person writes about their books. It stays on this device. Only the notes that they open, one by one,
 * go to the server, where those who have the same book can read them.
 */
export const notes = new Store<{ list: Note[] }>({ list: [] });
/** What the others have written about the open book. */
export const theirs = new Store<{ doc: string; list: TheirNote[] }>({ doc: '', list: [] });

export const notesOf = (doc: string, list = notes.get().list) => list.filter((n) => n.doc === doc);

const order = (a: { place?: Stretch; at: number }, b: { place?: Stretch; at: number }) =>
  // First those about the whole book, and the rest as they come in it.
  (a.place?.chapter ?? -1) - (b.place?.chapter ?? -1) || (a.place?.block ?? 0) - (b.place?.block ?? 0) || (a.place?.from ?? 0) - (b.place?.from ?? 0) || a.at - b.at;
export const inOrder = <N extends { place?: Stretch; at: number }>(l: N[]): N[] => [...l].sort(order);

export function quoteOf(c: DocContent, p: Stretch): string {
  const blocks = c.chapters[p.chapter]?.blocks ?? [];
  const out: string[] = [];
  for (let b = p.block; b <= p.last && blocks[b]; b++) out.push(blocks[b].text.slice(b === p.block ? p.from : 0, b === p.last ? p.to : undefined));
  return out.join('\n').trim();
}

/** Someone else's copy may have been read from another file: the note goes where the same words are. */
export function settle<N extends { place?: Stretch; quote?: string }>(n: N, c: DocContent): N {
  if (!n.place || !n.quote || n.place.lang || quoteOf(c, n.place) === n.quote) return n;
  const line = n.quote.split('\n')[0];
  for (let chapter = 0; line && chapter < c.chapters.length; chapter++)
    for (const [block, b] of c.chapters[chapter].blocks.entries()) {
      const from = b.text.indexOf(line);
      if (from >= 0) return { ...n, place: { chapter, block, from, last: block, to: from + line.length } };
    }
  return { ...n, place: undefined };
}

/** Leaves a note written, new or not. Without text there is no note. */
export async function saveNote(n: Note) {
  const text = n.text.trim();
  const old = notes.get().list.find((x) => x.id === n.id);
  if (!text) return old && dropNote(old);
  if (old && old.text === text && !!old.open === !!n.open) return;
  const next: Note = {
    ...n, text,
    ...(old && old.text !== text && { edited: after(old.edited ?? old.at), base: old.base ?? old.edited ?? old.at, trail: old.base === undefined ? undefined : [...(old.trail ?? []), old.edited ?? old.at].slice(-50) }),
    ...(old && !!old.open !== !!n.open && { shown: after(old.shown ?? old.at) }),
  };
  notes.set((s) => ({ list: [...s.list.filter((x) => x.id !== n.id), next] }));
  if (!old) keepSafe();
  try {
    await putNotes([next]);
  } catch {
    toast(t('noteFailed'), 'error');
  }
  if (next.open || old?.open) void syncNotes(next.doc);
}

export const newNote = (doc: string, place?: Stretch, quote?: string): Note => ({ id: newId(), doc, text: '', at: moment(), ...(place && { place, quote }) });

export async function dropNote(n: Note) {
  // All at once: what comes from another device in the meantime must not bring it back.
  notes.set((s) => ({ list: s.list.filter((x) => x.id !== n.id) }));
  await Promise.all([forget(n.doc, n.id, Math.max(n.at, n.edited ?? 0, n.shown ?? 0), [...(n.base === undefined ? [] : [n.base]), ...(n.trail ?? []), n.edited ?? n.at]), deleteNotes([n.id])]);
  if (n.open) void syncNotes(n.doc);
  toast(t('noteDeleted'), 'info', { label: t('undo'), run: () => void restoreNotes([n]) });
}

/** When what is read here goes to other devices, they also have to know what was taken away. */
export const forget = (doc: string, id: string, last?: number, texts?: number[]) =>
  settings.get().servers.some((s) => s.sync) ? update(doc, (d) => ({ gone: { ...d.gone, [id]: after(last) }, ...(texts && { wiped: { ...d.wiped, [id]: texts } }) })) : Promise.resolve();

export async function restoreNotes(all: Note[]) {
  if (!all.length) return;
  const gone = library.get().docs.find((d) => d.id === all[0].doc)?.gone;
  // It comes back after having gone, also for the others.
  const list = all.map((n) => (gone?.[n.id] ? { ...n, edited: after(gone[n.id]), ...(n.open && { shown: after(gone[n.id]) }) } : n));
  if (list.some((n) => gone?.[n.id])) await update(all[0].doc, (d) => ({ gone: Object.fromEntries(Object.entries(d.gone ?? {}).filter(([id]) => !list.some((n) => n.id === id))) }));
  notes.set((s) => ({ list: [...s.list.filter((x) => !list.some((n) => n.id === x.id)), ...list] }));
  await putNotes(list);
  if (list.some((n) => n.open)) void syncNotes(list[0].doc);
}

// The others

/** The server where the notes of this book can be read by others. */
export function notesServer(d: DocMeta | null | undefined): ServerConfig | null {
  const s = activeServer(settings.get());
  return d && s?.kind === 'aedo' && s.library && s.notes && (s.use !== 'family' || s.me) && bookOf(d) && !isPrivate(d) ? s : null;
}

/**
 * Where the others can read a note of mine: in the book, when it is on the server, or in my profile, when the family
 * sees that I have it. If neither, a note is only for me and there is nothing to choose.
 */
export function readAt(d: DocMeta | null | undefined): 'book' | 'profile' | null {
  if (!d) return null;
  if (notesServer(d)) return 'book';
  const s = activeServer(settings.get());
  return s?.kind === 'aedo' && s.use === 'family' && s.me && s.apart && s.show?.books && visible(d) && !bookOf(d) ? 'profile' : null;
}

/** What is sent of a note. */
export const slip = ({ id, text, at, edited, shown, place, quote }: Note) => ({ id, text, at, edited, shown, place, quote });

/** A book that has just gone up takes with it the notes that were in my profile. */
export function startNotes() {
  let { books } = shelf.get();
  shelf.subscribe(() => {
    if (books === shelf.get().books) return;
    books = shelf.get().books;
    const open = new Set(notes.get().list.filter((n) => n.open).map((n) => n.doc));
    for (const d of library.get().docs) if (open.has(d.id) && !d.told && notesServer(d)) void syncNotes(d.id, true);
  });
}

const asking = new Map<string, Promise<void>>();
/** Takes there the notes that are open, all of them each time, and brings those of the others. `only` takes, for a book that is not being looked at. */
export function syncNotes(id: string, only = false): Promise<void> {
  const job = (asking.get(id) ?? Promise.resolve()).then(async () => {
    const d = library.get().docs.find((x) => x.id === id);
    const s = notesServer(d);
    if (!d || !s) return;
    const mine = notesOf(id).filter((n) => n.open);
    try {
      const all = mine.length || d.told
        ? await sendNotes(s, bookOf(d)!.id, { name: settings.get().noteName, notes: mine.map(slip) })
        : await getNotes(s, bookOf(d)!.id);
      if (!!d.told !== (mine.length > 0)) await update(id, () => ({ told: mine.length > 0 }));
      if (only) return;
      // Those that came here from another device of mine are already among my notes.
      const own = new Set(notesOf(id).map((n) => n.id));
      const r = all.filter((n) => !own.has(n.id));
      const c = r.length ? await getContent(id) : undefined;
      theirs.set({ doc: id, list: c ? r.map((n) => settle(n, c)) : r });
    } catch (e) {
      // It will go the next time the book is opened.
      if (!(e instanceof ServerError)) console.error(e);
    }
  });
  asking.set(id, job);
  return job;
}
