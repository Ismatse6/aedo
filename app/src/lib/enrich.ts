import { describe, fromFileName, type Genre } from './books';
import { coverUrl, lookUp, mayAsk } from './catalog';
import { getContent, getCover, putCover, putDoc } from './db';
import { library } from './library';
import { player } from './player';
import { settings } from './settings';
import { faceOf } from './tongue';
import type { DocMeta } from './types';

/** Fills in the card of each document in the background: first what its text says, then the catalogue. */

export async function update(id: string, change: (d: DocMeta) => Partial<DocMeta>) {
  const d = library.get().docs.find((x) => x.id === id);
  if (!d) return;
  const next = { ...d, ...change(d) };
  library.set((l) => ({ docs: l.docs.map((x) => (x.id === id ? next : x)) }));
  if (player.get().doc?.id === id) player.set((p) => ({ doc: faceOf(next, p.content) }));
  await putDoc(next);
}

/** What the person wrote stays; the rest is replaced only by something better. */
export function merge(d: DocMeta, f: { title: string; author?: string; year?: number; genres: Genre[]; publisher?: string; work: string; byIsbn: boolean }): Partial<DocMeta> {
  const own = new Set(d.own ?? []);
  return {
    looked: Date.now(),
    work: f.work,
    ...(d.named && !own.has('title') && { title: f.title, named: false }),
    ...(!d.author && !own.has('author') && f.author && { author: f.author }),
    // The year the work was first published says more than that of a reprint.
    ...(!own.has('year') && f.year && { year: Math.min(f.year, d.year ?? Infinity) }),
    ...(!own.has('genres') && f.genres.length && { genres: f.genres }),
    ...(!own.has('publisher') && !d.publisher && f.byIsbn && f.publisher && { publisher: f.publisher }),
  };
}

let running = false;
let again = false;
/** The one someone is looking at goes first. */
let urgent = '';

/** How long to leave the catalogue alone after it fails. */
const REST = 60000;
let later: ReturnType<typeof setTimeout> | undefined;

export async function enrich(first = ''): Promise<void> {
  urgent = first || urgent;
  if (running) return void (again = true);
  running = true;
  clearTimeout(later);
  try {
    // Documents added before Aedo kept these cards.
    for (const d of library.get().docs.filter((x) => !x.form)) {
      const c = await getContent(d.id);
      const facts = c ? describe({ title: d.title, author: d.author, chapters: c.chapters }, d.kind, d.chars) : { form: 'document' as const };
      await update(d.id, () => facts);
    }
    const failed = new Set<string>();
    while (mayAsk()) {
      const left = library.get().docs.filter((x) => x.form === 'book' && !x.looked && !failed.has(x.id));
      const d = left.find((x) => x.id === urgent) ?? left[0];
      if (!d) break;
      const { id } = d;
      let found;
      try {
        found = await lookUp({ title: d.title, author: d.author, isbn: d.isbn, lang: d.lang, named: d.named });
      } catch {
        // One slow answer should not leave the rest without their cards; three mean that the catalogue is down.
        failed.add(id);
        if (failed.size < 3) continue;
        break;
      }
      if (!found) {
        // Even without the catalogue, "Author - Title" can be told apart when the author is known.
        const guess = d.named && d.author ? fromFileName(d.title).find((g) => g.author === d.author) : undefined;
        await update(id, () => ({ looked: Date.now(), ...(guess && { title: guess.title, named: false }) }));
        continue;
      }
      await update(id, (now) => merge(now, found));
      if (found.cover && !(await getCover(id))) await cover(id, found.cover).catch(() => {});
    }
    if (failed.size) later = setTimeout(() => void enrich(), REST);
  } catch {
    // The library could not be read: it goes on the next time the app starts or something is added.
  } finally {
    running = false;
    if (again) {
      again = false;
      void enrich();
    }
  }
}

async function cover(id: string, n: number) {
  const r = await fetch(coverUrl(n, 'L'), { referrerPolicy: 'no-referrer', credentials: 'omit' });
  const b = await r.blob();
  // The catalogue answers with a single pixel when it has lost the picture.
  if (r.ok && b.size > 2000 && library.get().docs.some((d) => d.id === id)) await putCover(id, b);
}

if (typeof window !== 'undefined') {
  addEventListener('online', () => void enrich());
  let on = settings.get().catalog;
  settings.subscribe(() => {
    if (!on && settings.get().catalog) void enrich();
    on = settings.get().catalog;
  });
}
