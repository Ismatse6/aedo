import { bytes, useT } from '../lib/i18n';
import { useStore } from '../lib/store';
import { install, news, update } from '../lib/update';
import { Icon } from './icons';
import { Sheet } from './kit';

/** A new version of the Android app: what it brings, and the button that installs it. */
export function Update() {
  const t = useT();
  const { release, open, state, percent } = useStore(update, (s) => s);
  if (!open || !release) return null;
  const list = news(release);
  const busy = state === 'bringing' || state === 'installing';
  return (
    <Sheet calm title={`Aedo ${release.version}`} onClose={() => update.set({ open: false })}>
      {list.length > 0 && <ul className="news">{list.map((x) => <li key={x}>{x}</li>)}</ul>}
      {busy ? (
        <div>
          <p role="status">{state === 'bringing' ? t('updateBrings', { p: percent }) : t('updateInstalls')}</p>
          <div className="meter" style={{ marginTop: 10 }}><i style={{ width: `${Math.max(3, percent)}%` }} /></div>
        </div>
      ) : (
        <>
          {state === 'failed' && <p className="err" role="alert">{t('updateFailed')}</p>}
          <p className="hint">{t(state === 'asking' ? 'updateAllow' : 'updateHint')}</p>
          <button className="btn main" onClick={() => void install()}><Icon name="download" size={19} />{t('update')}{release.size ? ` (${bytes(release.size)})` : ''}</button>
        </>
      )}
    </Sheet>
  );
}
