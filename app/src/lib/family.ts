import { library, toast } from './library';
import { addPerson, changePerson, choosePerson, confirmDevice, dropPerson, getFamily, sendShown, ServerError, setAdmin, setUse } from './server';
import { activeServer, settings } from './settings';
import { notes, slip } from './notes';
import { skew } from './sign';
import { bookOf, shelf, visible } from './shared';
import { refreshServer, status } from './speech';
import { Store } from './store';
import type { Claim, DocMeta, Note, Person, Relative, ServerConfig, Shown, ShownBook, Use } from './types';

/**
 * The family that uses a server. Each one says who they are, and what they show is decided here, on their device:
 * the server only has what was sent to it, and nobody can turn it on from somewhere else.
 */
export const family = new Store<{ server: string; state: 'none' | 'loading' | 'ready' | 'failed'; people: Relative[]; me: string | null; /** Devices that have to be recognised, by me or as administrator. */ asks: Claim[] }>({ server: '', state: 'none', people: [], me: null, asks: [] });
/** The server that has just been linked: the person is asked who they are. */
export const fresh = new Store<{ id: string }>({ id: '' });

/** The server in use, when it is of a family. */
export const familyServer = (s = settings.get()): ServerConfig | null => {
  const a = activeServer(s);
  return a?.kind === 'aedo' && a.use === 'family' ? a : null;
};
/** And I have said who I am. */
export const inFamily = (s = settings.get()) => {
  const f = familyServer(s);
  return f?.me ? f : null;
};

const patchServer = (id: string, change: Partial<ServerConfig>) => settings.set((x) => ({ servers: x.servers.map((y) => (y.id === id ? { ...y, ...change } : y)) }));

let rev = -1;
export async function loadFamily(force = false): Promise<void> {
  const s = familyServer();
  if (!s) return void (family.get().state !== 'none' && family.set({ server: '', state: 'none', people: [], me: null, asks: [] }));
  if (family.get().server !== s.id) {
    rev = -1;
    family.set({ server: s.id, state: 'loading', people: [], me: null, asks: [] });
  }
  if (!force && rev >= 0 && rev === status.get().info?.family?.rev) return;
  try {
    const r = await getFamily(s);
    if (family.get().server !== s.id) return;
    rev = r.rev;
    family.set({ state: 'ready', people: r.people, me: r.me, asks: r.asks ?? [] });
    // The server has lost what I show, perhaps because for a moment it was not of a family.
    const there = r.people.find((p) => p.id === r.me)?.shows;
    if (there && (['reading', 'books'] as const).some((k) => s.show?.[k] && !there.includes(k))) {
      sent.delete(s.id);
      later(1000);
    }
  } catch {
    if (family.get().server === s.id && family.get().state !== 'ready') family.set({ state: 'failed' });
  }
}

/** After any change: the server says who I am now, and who is there. */
export async function again() {
  await refreshServer();
  await loadFamily(true);
}

export async function use(s: ServerConfig, how: Use) {
  await setUse(s, how);
  await again();
}
export async function beSomeone(s: ServerConfig, who: string | { name: string; color?: number }) {
  if (typeof who === 'object') await addPerson(s, { ...who, me: true });
  else await choosePerson(s, who);
}
export async function invite(s: ServerConfig, name: string, color?: number) {
  await addPerson(s, { name, color });
  await loadFamily(true);
}
export async function edit(s: ServerConfig, p: Person) {
  await changePerson(s, p);
  await again();
}
export async function recognise(s: ServerConfig, device: string, yes: boolean) {
  await confirmDevice(s, device, yes);
  await again();
}
export async function appoint(s: ServerConfig, id: string, admin: boolean) {
  await setAdmin(s, id, admin);
  await again();
}
/** `gone` leaves their profile before it stops existing. */
export async function expel(s: ServerConfig, id: string, gone: () => void) {
  await dropPerson(s, id);
  gone();
  await again();
}

// What I show

const HOUR = 3600000;
const RECENT = 60 * 24 * HOUR;

export function shownBy(docs: DocMeta[], show: ServerConfig['show'] = {}, now = Date.now(), written: Note[] = [], by = 0): { reading?: ShownBook[]; books?: ShownBook[] } {
  const card = (d: DocMeta): ShownBook => ({ title: d.title, author: d.author, book: bookOf(d)?.id });
  const mine = docs.filter(visible);
  // Those of a book of the server go with it.
  const said = (d: DocMeta) => (bookOf(d) ? [] : written.filter((n) => n.open && n.doc === d.id).map((n) => slip(n, by)));
  return {
    ...(show.reading && {
      reading: mine
        .filter((d) => !d.finishedAt && d.progress > 0.003 && d.openedAt && now - d.openedAt < RECENT)
        .sort((a, b) => b.openedAt! - a.openedAt!)
        .slice(0, 5)
        // The hour is enough to say the day, and the minute is nobody's business.
        .map((d) => ({ ...card(d), progress: Math.round(d.progress * 100), at: Math.floor(d.openedAt! / HOUR) * HOUR })),
    }),
    ...(show.books && { books: [...mine].sort((a, b) => b.addedAt - a.addedAt).map((d) => ({ ...card(d), done: !!d.finishedAt || undefined, favorite: d.favorite || undefined, ...(said(d).length && { notes: said(d) }) })) }),
  };
}

/** What the server has from this device, to send it only when it changes. */
const sent = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let sending = false;

async function send() {
  clearTimeout(timer);
  timer = undefined;
  const s = inFamily();
  // Without the list of the server, the books would lose their link to it.
  if (!s || status.get().state !== 'online' || !library.get().loaded) return;
  if (sending) return later(500);
  // Nor would it be known which ones are only mine. It comes back here when the list arrives.
  if (s.library && (shelf.get().server !== s.id || shelf.get().state !== 'ready')) return;
  const what = shownBy(library.get().docs, s.show, Date.now(), s.apart ? notes.get().list : [], Math.round(skew(s.token!)));
  const text = JSON.stringify([s.me!.id, what]);
  if (sent.get(s.id) === text) return;
  sending = true;
  try {
    await sendShown(s, what);
    sent.set(s.id, text);
  } catch (e) {
    if (!(e instanceof ServerError)) console.error(e);
    // It goes the next time the server is seen.
  } finally {
    sending = false;
  }
}
/** What the person takes away must not wait. */
export const showNow = () => void send();
const later = (ms: number) => {
  timer ??= setTimeout(() => void send(), ms);
};

/** Turning something on or off is done at once. */
export async function setShow(s: ServerConfig, what: Shown, on: boolean) {
  patchServer(s.id, { show: { ...settings.get().servers.find((x) => x.id === s.id)?.show, [what]: on } });
  await send();
  await loadFamily(true);
}
/** The first answer about all of it. Showing nothing is one too, and it is not asked again. */
export async function setShown(s: ServerConfig, show: NonNullable<ServerConfig['show']>) {
  patchServer(s.id, { show });
  await send();
  await loadFamily(true);
}
export const setNoteOpen = (s: ServerConfig, noteOpen: boolean) => patchServer(s.id, { noteOpen });
/** Its administrator has closed the question of who uses it: it stays in Settings. */
export const useLater = (s: ServerConfig) => patchServer(s.id, { useLater: true });

/** Before leaving a server: nothing of mine stays in sight there. */
export function hideAll(s: ServerConfig) {
  sent.delete(s.id);
  if (s.use === 'family' && s.me) void sendShown(s, {}).catch(() => {});
}

export const say = (e: unknown, t: (k: 'familyChanged' | 'p_unreachable') => string) => {
  if (!(e instanceof ServerError)) console.error(e);
  toast(e instanceof ServerError && e.problem === 'failed' ? e.detail || t('familyChanged') : t('p_unreachable'), 'error');
  void again();
};

export function startFamily() {
  const look = () => {
    if (status.get().state !== 'online') return;
    void loadFamily();
    later(1500);
  };
  look();
  status.subscribe(look);
  let { books } = shelf.get();
  // Some may be only mine now, and that does not wait.
  shelf.subscribe(() => {
    if (books === shelf.get().books) return;
    books = shelf.get().books;
    if (inFamily()) showNow();
  });
  notes.subscribe(() => void (inFamily()?.show?.books && showNow()));
  let docs = library.get().docs;
  // While something is being read this changes with every sentence.
  library.subscribe(() => {
    if (docs === library.get().docs) return;
    docs = library.get().docs;
    if (inFamily()) later(8000);
  });
}
