import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/** What the Android app adds to the web page. In a browser nothing here runs. */

interface Received {
  name?: string;
  mime?: string | null;
  path?: string;
  text?: string;
  link?: string;
  title?: string | null;
  error?: boolean;
  /** The notice of a new version was tapped. */
  update?: boolean;
}

interface AedoPlugin {
  session(o: { title: string; artist: string; playing: boolean; duration: number; position: number; rate: number; art?: string }): Promise<void>;
  /** Asks for the permission to show the controls outside the app, only once. */
  controls(): Promise<void>;
  clear(): Promise<void>;
  /** Keeps the app going while audio is downloaded, with its progress in a notice. */
  download(o: { on: boolean; title?: string; percent?: number }): Promise<void>;
  downloaded(o: { title: string; text: string }): Promise<void>;
  /** Looks once a day for a new version, also with the app closed. */
  updateNotices(o: { on: boolean }): Promise<void>;
  update(o: { url: string; sha256: string; ask: boolean }): Promise<{ allowed: boolean }>;
  take(): Promise<{ items: Received[] }>;
  discard(o: { path: string }): Promise<void>;
  append(o: { data: string; first: boolean }): Promise<void>;
  save(o: { name: string; mime: string }): Promise<void>;
  /** What had been written is no longer wanted. */
  drop(): Promise<void>;
  background(o: { color: string }): Promise<void>;
  leave(): Promise<void>;
  voices(): Promise<{ voices: { id: string; lang: string; quality: number; network: boolean }[] }>;
  /** With `now`, what was waiting to be said is forgotten. */
  synthesize(o: { text: string; voice: string; lang: string; now?: boolean }): Promise<{ path: string }>;
  voiceSettings(): Promise<void>;
  /** Whether the app may see the files of the phone. When asked, it opens the screen where that is allowed. */
  storage(o: { ask: boolean }): Promise<{ granted: boolean }>;
  findBooks(): Promise<{ files: { path: string; name: string; folder: string; size: number }[] }>;
  addListener(event: 'back', f: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'control', f: (e: { type: string; at?: number }) => void): Promise<PluginListenerHandle>;
  /** An empty error: the person said no. */
  addListener(event: 'update', f: (e: { percent: number; error?: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'received', f: () => void): Promise<PluginListenerHandle>;
}

export const isNative = Capacitor.isNativePlatform();
export const native = registerPlugin<AedoPlugin>('Aedo');

export function base64(blob: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok((r.result as string).split(',')[1] ?? '');
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });
}

export const fileUrl = (path: string) => Capacitor.convertFileSrc(path);

/** Reads a file the app left in its own cache, and removes it from there. */
export async function takeFile(path: string): Promise<Blob> {
  const blob = await (await fetch(Capacitor.convertFileSrc(path))).blob();
  void native.discard({ path });
  return blob;
}

let saving: Promise<unknown> = Promise.resolve();
/** Saves a file to Downloads, one at a time: on the other side they are all written in the same place. */
export function saveFile(blob: Blob, name: string, done?: (share: number) => void): Promise<void> {
  const job = saving.then(() => write(blob, name, done));
  saving = job.catch(() => {});
  return job;
}
/** It travels in pieces because the bridge only carries text. */
async function write(blob: Blob, name: string, done?: (share: number) => void): Promise<void> {
  const step = 3 * 256 * 1024;
  try {
    for (let i = 0; i < blob.size; i += step) {
      await native.append({ data: await base64(blob.slice(i, i + step)), first: i === 0 });
      done?.(Math.min(1, (i + step) / blob.size));
    }
    await native.save({ name, mime: blob.type });
  } catch (e) {
    // Stopped halfway, or without room: it may be the whole library.
    await native.drop().catch(() => {});
    throw e;
  }
}

export interface Arrived {
  files: File[];
  /** Something came that could not be read. */
  failed?: boolean;
  /** From the browser: the data to link a server. */
  pair?: string;
  text?: string;
  title?: string;
  update?: boolean;
}

/** Documents opened or shared from other apps, including the one that started this app. */
export function onReceive(f: (a: Arrived) => void): () => void {
  if (!isNative) return () => {};
  const take = async () => {
    const { items } = await native.take();
    const files: File[] = [];
    for (const i of items) {
      if (i.link) f({ files: [], pair: i.link.split('?')[1] ?? '' });
      if (i.text) f({ files: [], text: i.text, title: i.title ?? undefined });
      if (i.update) f({ files: [], update: true });
      if (i.error) f({ files: [], failed: true });
      if (!i.path) continue;
      files.push(new File([await takeFile(i.path)], i.name ?? 'document', { type: i.mime ?? '' }));
    }
    if (files.length) f({ files });
  };
  const h = native.addListener('received', () => void take());
  void h.then(take);
  return () => void h.then((x) => x.remove());
}
