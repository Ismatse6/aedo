import { APK, BETA, SITE } from '../config';
import { t, uiLang } from './i18n';
import { toast } from './library';
import { isNative, native } from './native';
import { settings } from './settings';
import { Store } from './store';

/** The Android app does not come from a store, so it looks after its own updates. */

interface Release {
  version: string;
  sha256?: string;
  size?: number;
  news?: Record<string, string[]>;
}

export const update = new Store<{
  /** Newer than this one. */
  release: Release | null;
  open: boolean;
  /** asking: Android wants to know whether Aedo may install apps. */
  state: 'idle' | 'asking' | 'bringing' | 'installing' | 'failed';
  percent: number;
}>({ release: null, open: false, state: 'idle', percent: 0 });

const rank = (v: string) => v.split('.').reduce((n, x) => n * 1000 + (parseInt(x) || 0), 0);

const ASKED = 'aedo.updating';
let looked = 0;
export async function look(): Promise<void> {
  looked = Date.now();
  if (BETA) return;
  try {
    const release = (await (await fetch(`${SITE}/dl/app.json`, { cache: 'no-store' })).json()) as Release;
    if (rank(release.version) > rank(__APP_VERSION__)) update.set({ release });
  } catch {
    looked = 0; // Without internet there is nothing to say.
  }
}

export const show = () => update.set({ open: true });
export const news = (r: Release) => r.news?.[uiLang()] ?? [];

/** Downloads it and installs it over this one. Everything of the person stays. */
export async function install(ask = true) {
  const { release, state } = update.get();
  if (!release || state === 'bringing' || state === 'installing') return;
  // Published without its sum: as before, through the browser.
  if (!release.sha256) return void open(APK, '_blank');
  update.set({ state: 'bringing', percent: 0 });
  try {
    const { allowed } = await native.update({ url: APK, sha256: release.sha256, ask });
    if (allowed) return localStorage.removeItem(ASKED);
    // Some versions of Android restart the app when it is allowed.
    if (ask) localStorage.setItem(ASKED, String(Date.now()));
    update.set({ state: ask ? 'asking' : 'idle' });
  } catch {
    update.set({ state: 'failed' });
  }
}

export function setupUpdates() {
  if (!isNative || BETA) return;
  void native.addListener('update', ({ percent, error }) => {
    if (error === undefined) return update.set({ percent, state: percent >= 100 ? 'installing' : 'bringing' });
    update.set({ state: error ? 'failed' : 'idle' });
  });
  void look().then(() => {
    if (!update.get().release) return;
    const since = Date.now() - Number(localStorage.getItem(ASKED) ?? 0);
    localStorage.removeItem(ASKED);
    if (since < 5 * 60e3) {
      show();
      void install(false);
    } else if (!update.get().open) toast(t('appUpdate'), 'info', { label: t('update'), run: show });
  });
  void native.updateNotices({ on: settings.get().updateNotices });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Back from giving permission.
    if (update.get().state === 'asking') {
      update.set({ state: 'idle' });
      void install(false);
    } else if (Date.now() - looked > 6 * 3600e3) void look();
  });
}
