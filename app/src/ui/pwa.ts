import { t } from '../lib/i18n';
import { toast } from '../lib/library';
import { isNative } from '../lib/native';
import { Store } from '../lib/store';
import { setupUpdates } from '../lib/update';

interface PromptEvent extends Event { prompt: () => Promise<void> }
export const installPrompt = new Store<{ event: PromptEvent | null }>({ event: null });

export function setupPwa() {
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt.set({ event: e as PromptEvent });
  });
  addEventListener('appinstalled', () => installPrompt.set({ event: null }));
  setupUpdates();
  if (!('serviceWorker' in navigator) || import.meta.env.DEV || isNative) return;
  const had = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (had && !reloading) {
      reloading = true;
      location.reload();
    }
  });
  void navigator.serviceWorker.register('./sw.js').then((r) => {
    const offer = () => {
      if (r.waiting && navigator.serviceWorker.controller) toast(t('updated'), 'info', { label: t('reload'), run: () => r.waiting?.postMessage('update') });
    };
    offer();
    r.addEventListener('updatefound', () => r.installing?.addEventListener('statechange', offer));
  }).catch(() => {});
}
