import { useState } from 'react';
import { exportAudio, stopTaking, taking, type Format } from '../lib/export';
import { useT } from '../lib/i18n';
import { library } from '../lib/library';
import { Store, useStore } from '../lib/store';
import { Going, Segmented, Sheet } from './kit';

const open = new Store<{ id: string }>({ id: '' });
export const takeOut = (id: string) => open.set({ id });

/** The audio of a document in a file. Closing it does not stop it. */
export function Export() {
  const t = useT();
  const { id } = useStore(open, (x) => x);
  const job = useStore(taking, (x) => x);
  const [format, setFormat] = useState<Format>('m4b');
  const d = useStore(library, (l) => l.docs.find((x) => x.id === (job.id || id)));
  if (!id || !d) return null;
  const close = () => open.set({ id: '' });
  return (
    <Sheet title={t('exportAudio')} onClose={close} calm>
      <p>{d.title}</p>
      {job.id ? (
        <>
          <Going text={t('exporting', { p: Math.floor(job.share * 100) })} share={job.share} />
          <p className="hint">{t('exportStay')}</p>
          <div className="row end"><button className="btn" onClick={stopTaking}>{t('cancel')}</button></div>
        </>
      ) : (
        <>
          <Segmented label={t('exportFormat')} value={format} onChange={setFormat} options={[{ value: 'm4b', label: 'M4B' }, { value: 'mp3', label: 'MP3' }]} />
          <p className="hint">{t(format === 'm4b' ? 'exportM4b' : 'exportMp3')}</p>
          <div className="row end"><button className="btn main" onClick={() => void exportAudio(d.id, format).then((done) => done && open.get().id === d.id && close())}>{t('exportGo')}</button></div>
        </>
      )}
    </Sheet>
  );
}
