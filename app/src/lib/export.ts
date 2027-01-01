import { getClip, getCover } from './db';
import { t } from './i18n';
import { toast } from './library';
import { frames, index, tag, type Mark } from './mp3';
import { recorded } from './offline';
import { deliver } from './save';
import { Store } from './store';

/** The audio of a document in a file, for other apps and players. */
export type Format = 'm4b' | 'mp3';

type Book = NonNullable<Awaited<ReturnType<typeof recorded>>>;
type Step = (share: number) => void;
/** Saving it also takes a while on a phone. */
const SAVING = 0.05;

async function mp3({ d, clips }: Book, signal: AbortSignal, step: Step): Promise<Blob> {
  const parts: BlobPart[] = [];
  const marks: Mark[] = [];
  let seconds = 0;
  let last = -1;
  let count = 0;
  let size = 0;
  const points: [number, number][] = [];
  for (const [i, l] of clips.entries()) {
    signal.throwIfAborted();
    const c = await getClip(l.key);
    if (!c) continue;
    if (l.chapter !== last) marks.push({ title: l.title, start: seconds, end: 0 });
    last = l.chapter;
    const f = frames(new Uint8Array(c.data));
    parts.push(f.data as Uint8Array<ArrayBuffer>);
    seconds += f.seconds;
    count += f.count;
    size += f.data.length;
    points.push([seconds, size]);
    marks[marks.length - 1].end = seconds;
    step(i / clips.length);
  }
  if (count) parts.unshift(index(parts[0] as Uint8Array, count, points) as Uint8Array<ArrayBuffer>);
  parts.unshift(tag({ title: d.title, artist: d.author, note: t('madeByMachine'), seconds, marks }) as Uint8Array<ArrayBuffer>);
  return new Blob(parts, { type: 'audio/mpeg' });
}

/** Players of audiobooks only take these two kinds of picture. */
async function picture(id: string): Promise<{ data: Uint8Array<ArrayBuffer>; png: boolean } | undefined> {
  const c = await getCover(id);
  if (!c) return;
  // What it says it is, is not always what it is.
  const data = new Uint8Array(c.data);
  const starts = (...b: number[]) => b.every((x, i) => data[i] === x);
  if (starts(0xff, 0xd8, 0xff)) return { data, png: false };
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { data, png: true };
  try {
    const b = await createImageBitmap(new Blob([c.data], { type: c.mime }));
    const canvas = Object.assign(document.createElement('canvas'), { width: b.width, height: b.height });
    canvas.getContext('2d')!.drawImage(b, 0, 0);
    const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    return jpeg ? { data: new Uint8Array(await jpeg.arrayBuffer()), png: false } : undefined;
  } catch {
    return;
  }
}

/** What is being taken out. One at a time: it takes the whole processor. */
export const taking = new Store<{ id: string; format: Format; share: number }>({ id: '', format: 'm4b', share: 0 });
let control = new AbortController();
export const stopTaking = () => control.abort();

/** True when the file has been handed over. */
export async function exportAudio(id: string, format: Format): Promise<boolean> {
  if (taking.get().id) return false;
  control = new AbortController();
  const { signal } = control;
  taking.set({ id, format, share: 0 });
  // With the screen off, a phone would leave it halfway.
  const awake = await navigator.wakeLock?.request('screen').catch(() => undefined);
  try {
    const book = await recorded(id);
    if (!book) return true;
    const step = (share: number) => taking.set({ share: share * (1 - SAVING) });
    const made = format === 'm4b' ? await import('./m4b').catch((e) => void console.error(e)) : undefined;
    if (format === 'm4b' && !made) {
      // It is not among what the app keeps from the start, because few people need it and it is big.
      toast(t(navigator.onLine ? 'exportReload' : 'exportFirst'), 'error');
      return false;
    }
    signal.throwIfAborted();
    const { file: blob, damaged } = !made ? { file: await mp3(book, signal, step), damaged: 0 } : await made.m4b({ title: book.d.title, artist: book.d.author, note: t('madeByMachine'), cover: await picture(id) }, book.clips, signal, step);
    signal.throwIfAborted();
    await deliver(blob, book.d.title, format, t('exported', { f: format.toUpperCase() }), (share) => {
      signal.throwIfAborted();
      taking.set({ share: 1 - SAVING + share * SAVING });
    });
    if (damaged) toast(t('exportShort', { n: damaged }), 'error');
    return true;
  } catch (e) {
    if (signal.aborted) return false;
    console.error(e);
    toast(t((e as Error).name === 'BadClips' ? 'exportDamaged' : 'exportFailed'), 'error');
    return false;
  } finally {
    void awake?.release();
    taking.set({ id: '' });
  }
}
