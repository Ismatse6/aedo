import { ParseError } from './parse/errors';
import type { PageItems, TextItem } from './parse/layout';
import { engineAction, getInfo, readPage, ServerError } from './server';
import { activeServer, settings } from './settings';
import { refreshServer, runs, status } from './speech';

/** Reads the text of the image of a page. `width` and `height` are those of the page it belongs to. */
export type PageReader = (image: Blob, page: number, width: number, height: number) => Promise<PageItems>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server at home can read scans, though it may have to install the reader first. */
export const canScan = () => activeServer(settings.get())?.kind === 'aedo' && status.get().state === 'online' && !!status.get().info?.ocr;

/** There is a server that might read scans. Whether it can is known when it answers. */
export const mayScan = () => activeServer(settings.get())?.kind === 'aedo';

/** Gets the reader ready, installing it the first time. */
export async function pageReader(signal: AbortSignal, onStep: (installing: boolean) => void): Promise<PageReader> {
  if (status.get().state !== 'online') await refreshServer();
  const s = activeServer(settings.get());
  if (!s || !canScan()) throw new ParseError('scanned');
  let state = (await getInfo(s)).ocr!;
  if (state.state === 'available' || state.state === 'error') {
    if (!runs(status.get().info)) throw new ParseError('reader');
    state = await engineAction(s, 'ocr', 'install');
  }
  while (state.state === 'installing') {
    onStep(true);
    await wait(1200);
    if (signal.aborted) {
      void engineAction(s, 'ocr', 'cancel').catch(() => {});
      signal.throwIfAborted();
    }
    state = await getInfo(s).then((i) => i.ocr!, () => state);
  }
  if (state.state !== 'installed') throw new ServerError('failed', state.error);
  onStep(false);

  return async (image, page, width, height) => {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const r = await readPage(s, image, signal);
        const k = width / r.width;
        const items: TextItem[] = r.lines.map((l) => ({ str: spaced(l.text), x: l.x * k, y: l.y * k, w: l.w * k, h: l.h * k }));
        return { page, width, height, items };
      } catch (e) {
        signal.throwIfAborted();
        // A long book takes minutes: a network cut or a locked phone must not throw it away.
        if (attempt >= 8 || (e instanceof ServerError && e.problem === 'auth')) throw e;
        await wait(Math.min(15000, 1000 * 2 ** attempt));
      }
    }
  };
}

/** The reader sometimes loses the space after a mark: "modificación:20 de mayo", "cartas,libros". */
export const spaced = (text: string) => text.replace(/(\p{L})([,;:])(?=[\p{L}\d])/gu, (all, a, mark, at) => (/^\S*(:\/\/|@)/.test(text.slice(text.lastIndexOf(' ', at) + 1)) ? all : `${a}${mark} `));

/**
 * The box around a line says how tall its letters look, which changes with every "p" or "É", not its font size.
 * Lines close to the usual height are given that height, so that only real headings stand out.
 */
export function evenOut(pages: PageItems[]): PageItems[] {
  const all = pages.flatMap((p) => p.items.filter((i) => i.str.length > 20).map((i) => i.h));
  const sorted = (all.length ? all : pages.flatMap((p) => p.items.map((i) => i.h))).sort((a, b) => a - b);
  const usual = sorted[sorted.length >> 1] ?? 0;
  return pages.map((p) => ({
    ...p,
    items: p.items.map((i) => {
      const box = i.h > usual * 0.7 && i.h < usual * 1.35 ? usual : i.h;
      const h = box * 0.78;
      return { ...i, h, y: i.y + (i.h - h) / 2 };
    }),
  }));
}
