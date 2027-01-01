import { useRef, useState } from 'react';
import { BackupError, cancelCopy, copy, copying, open, restore, save, type Opened } from '../lib/backup';
import { uiLang, useT } from '../lib/i18n';
import { library, toast } from '../lib/library';
import { useStore } from '../lib/store';
import { Icon } from './icons';
import { Going, Sheet, Switch } from './kit';

/** In Settings: the whole library in a file, and back. */
export function Backup() {
  const t = useT();
  const { job, share } = useStore(copying, (x) => x);
  const empty = useStore(library, (l) => l.loaded && !l.docs.length);
  const [found, setFound] = useState<Opened | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const oops = (e: unknown) => {
    const quota = (e as Error).name === 'QuotaExceededError';
    if (!quota && !(e instanceof BackupError)) console.error(e);
    toast(t(quota ? 'backupFull' : e instanceof BackupError ? (e.problem === 'new' ? 'backupNew' : 'backupBad') : 'backupFailed'), 'error');
  };
  const keep = () => void copy('save', (signal, step) => save(signal, step, t('backupSaved'))).then((r) => {
    if (!r) return;
    if (r.without.length) toast(t('backupWithout', { n: r.without.length }), 'error');
    if (r.left.length) toast(t('backupLeft', { n: r.left.length }), 'error');
  }, oops);
  const bring = (b: Opened, all: boolean) => {
    setFound(null);
    void copy('restore', (signal, step) => restore(b, all, signal, (n, of) => step(of ? n / of : 1))).then((r) => {
      if (!r) return;
      toast(t('backupBack', { n: r.added, m: r.notes }));
      if (r.lost) toast(t('backupLost', { n: r.lost }), 'error');
      if (r.part) toast(t('backupPart', { n: r.part }), 'error');
    }, oops);
  };
  return (
    <section className="set">
      <h3>{t('backup')}</h3>
      <p className="hint">{t('backupHint')}</p>
      {job ? (
        <>
          <Going text={t(job === 'save' ? 'backupSaving' : 'backupBringing', { p: Math.round(share * 100) })} share={share} />
          <div className="row"><button className="btn small" onClick={cancelCopy}>{t('cancel')}</button></div>
        </>
      ) : (
        <div className="row wrap">
          <button className="btn small" disabled={empty} onClick={keep}><Icon name="download" size={18} />{t('backupSave')}</button>
          <button className="btn small" onClick={() => file.current!.click()}><Icon name="upload" size={18} />{t('backupBring')}</button>
        </div>
      )}
      <input
        ref={file} type="file" hidden accept=".zip,application/zip" aria-label={t('backupBring')}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void open(f).then(setFound, oops);
        }}
      />
      {found && <Found b={found} empty={empty} onClose={() => setFound(null)} onBring={(all) => bring(found, all)} />}
    </section>
  );
}

function Found({ b, empty, onClose, onBring }: { b: Opened; empty: boolean; onClose: () => void; onBring: (settings: boolean) => void }) {
  const t = useT();
  // On a new device everything is wanted. On one in use, its settings are the ones that someone chose here.
  const [all, setAll] = useState(empty);
  return (
    <Sheet title={t('backupAsk')} onClose={onClose} calm>
      <p>{t('backupWhat', { d: new Date(b.at).toLocaleDateString(uiLang(), { dateStyle: 'long' }), n: b.docs.length, m: b.notes.length })}</p>
      <p className="hint">{t('backupAdds')}</p>
      <Switch label={t('backupSettings')} hint={t('backupSettingsHint')} checked={all} onChange={setAll} />
      <div className="row end"><button className="btn main" onClick={() => onBring(all)}>{t('backupGo')}</button></div>
    </Sheet>
  );
}
