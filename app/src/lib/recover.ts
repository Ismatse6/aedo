import { getContent, getFile, putContent } from './db';
import { update } from './enrich';
import { library } from './library';
import { parseFile } from './parse';
import { player, refoot, reseat } from './player';
import { renew } from './shared';
import { shownIn } from './tongue';
import type { Chapter, DocMeta } from './types';

/**
 * The first versions threw the footnotes away when a file was read. They are recovered by reading it again: on their
 * own in those PDF whose pages are still here, and for the rest when the person adds the file once more.
 */

const find = (id: string) => library.get().docs.find((d) => d.id === id);
export const countFeet = (chapters: Chapter[]) => chapters.reduce((n, c) => n + c.blocks.reduce((m, b) => m + (b.foot?.length ?? 0), 0), 0);

/** Only if they are divided in the same way: every place that is noted down has to stay where it is. */
const same = (a: Chapter[], b: Chapter[]) =>
  a.length === b.length && a.every((c, i) => c.blocks.length === b[i].blocks.length && c.blocks.every((x, k) => x.text === b[i].blocks[k].text));

/** Adds to a document the notes of a new reading of the same file. False if it is not the same text, and then nothing is touched. */
export async function complete(id: string, chapters: Chapter[]): Promise<boolean> {
  const [d, old] = [find(id), await getContent(id)];
  if (!d || !old || !same(old.chapters, chapters)) return false;
  if (chapters.some((c) => c.blocks.some((b) => b.foot || b.apart))) {
    const full = old.chapters.map((c, i) => ({ ...c, blocks: c.blocks.map((b, k) => ({ ...b, foot: chapters[i].blocks[k].foot, apart: chapters[i].blocks[k].apart })) }));
    await reseat(id, shownIn(d), () => putContent({ ...old, chapters: full }));
    await refoot(id);
  }
  // A download counted its sentences without them: it has to be looked at again.
  await update(id, (x) => ({ noted: true, ...(x.saved && { saved: { ...x.saved, feet: undefined } }) }));
  void renew(id);
  return true;
}

/** The one that is already here with this text, now with its notes. */
export async function known(kind: DocMeta['kind'], chars: number, chapters: Chapter[]): Promise<DocMeta | undefined> {
  if (!['pdf', 'epub', 'docx', 'odt', 'rtf'].includes(kind)) return;
  for (const d of library.get().docs) if (d.kind === kind && !d.noted && !d.waiting && d.chars === chars && (await complete(d.id, chapters))) return find(d.id);
}

const quiet = () => new Promise<void>((done) => {
  const idle = () => !player.get().playing && !library.get().importing.length;
  const look = () => {
    if (!idle()) return;
    off.forEach((f) => f());
    done();
  };
  const off = [player.subscribe(look), library.subscribe(look)];
  look();
});

let busy = false;
/** One at a time, and never while something is being listened to: it is a lot of work for a phone. */
export async function recover() {
  if (busy) return;
  busy = true;
  try {
    for (const { id } of library.get().docs.filter((d) => d.kind === 'pdf' && d.hasOriginal && d.noted === undefined && !d.waiting)) {
      await quiet();
      const file = find(id) && (await getFile(id));
      if (!file) continue;
      // Noted down before trying: one that is too much for the device must not close the app every time it opens.
      await update(id, () => ({ noted: false }));
      try {
        const { doc } = await parseFile(new File([file.data], 'a.pdf', { type: 'application/pdf' }));
        await complete(id, doc.chapters);
      } catch { /* a scan, or damaged */ }
      await new Promise((done) => setTimeout(done, 300));
    }
  } finally {
    busy = false;
  }
}
