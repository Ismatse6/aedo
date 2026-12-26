import { t } from './i18n';
import { toast } from './library';
import { isNative, saveFile } from './native';

/** Hands a file made here to the person: in the downloads of the phone, or of the browser. */
export async function deliver(blob: Blob, title: string, ext: string, done: string) {
  const name = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'aedo'}.${ext}`;
  if (isNative) {
    await saveFile(blob, name);
    return toast(t('exportedTo', { f: 'Aedo' }));
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(done);
}
