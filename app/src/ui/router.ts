import { useSyncExternalStore } from 'react';

const sub = (f: () => void) => {
  addEventListener('hashchange', f);
  return () => removeEventListener('hashchange', f);
};

export const go = (path: string, replace = false) => {
  if (replace) {
    history.replaceState(null, '', `#${path}`);
    dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = path;
};

export function useRoute(): { name: string; arg: string; query: URLSearchParams } {
  const h = useSyncExternalStore(sub, () => location.hash);
  const [path, query = ''] = h.replace(/^#\/?/, '').split('?');
  const [name = '', arg = ''] = path.split('/');
  return { name, arg: decodeURIComponent(arg), query: new URLSearchParams(query) };
}

/** Android's back button: closes what is on top, then goes up one screen. False when there is nowhere to go. */
export function back(): boolean {
  const sheet = [...document.querySelectorAll('dialog[open]')].pop();
  const menu = (sheet ?? document).querySelector('[role="menu"], .findbar input');
  if (menu) menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  else if (sheet) sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
  else {
    const path = location.hash.replace(/^#\/?/, '').split('?')[0];
    if (!path) return false;
    go(path === 'connect' ? '/voice' : path.startsWith('family/') ? '/family' : path.startsWith('settings/') ? '/settings' : '/');
  }
  return true;
}
