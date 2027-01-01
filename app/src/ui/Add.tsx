import { useRef, useState } from 'react';
import { canLookInFolder } from '../lib/finder';
import { useT } from '../lib/i18n';
import { importFiles, importLink, importText, toast } from '../lib/library';
import { isNative } from '../lib/native';
import { ACCEPT, ParseError } from '../lib/parse';
import { canScan } from '../lib/scan';
import { ServerError } from '../lib/server';
import { activeServer, useSettings } from '../lib/settings';
import { AlsoShare } from './Shared';
import { Gutenberg } from './Gutenberg';
import { status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { DocMeta } from '../lib/types';
import { Icon } from './icons';
import { Sheet } from './kit';
import { go } from './router';

export function Add({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [mode, setMode] = useState<'menu' | 'text' | 'link' | 'free'>('menu');
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const touch = matchMedia('(pointer: coarse)').matches;
  const scans = useStore(status, canScan);
  const linkable = useSettings((s) => activeServer(s)?.kind === 'aedo');

  const take = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    onClose();
    go('/');
    const docs = await importFiles(files);
    if (docs.length === 1) go(`/read/${docs[0].id}`);
    else if (docs.length) toast(t('imported', { t: docs.map((d) => d.title).join(', ') }));
  };

  const run = async (f: () => Promise<DocMeta>) => {
    setBusy(true);
    setErr('');
    try {
      const d = await f();
      onClose();
      go(`/read/${d.id}`);
    } catch (e) {
      setErr(e instanceof ServerError && e.problem !== 'failed' ? t(`p_${e.problem}`) : t(e instanceof ParseError ? `err_${e.problem}` : 'err_fetch', { n: title || link }));
      setBusy(false);
    }
  };

  return (
    <Sheet title={t(mode === 'menu' ? 'addTitle' : mode === 'text' ? 'addText' : mode === 'free' ? 'addFree' : 'addLink')} onClose={onClose}>
      {mode === 'menu' && (
        <div className="choices">
          <button className="choice" onClick={() => file.current!.click()}><Icon name="file" size={24} /><span><b>{t('addFile')}</b><small>{t('addFileHint')}</small></span></button>
          {(isNative || canLookInFolder()) && <button className="choice" onClick={() => { onClose(); go('/find'); }}><Icon name="folder" size={24} /><span><b>{t(isNative ? 'findBooks' : 'lookFolder')}</b><small>{t('findBooksHint')}</small></span></button>}
          {touch && scans && <button className="choice" onClick={() => camera.current!.click()}><Icon name="camera" size={24} /><span><b>{t('addPhoto')}</b><small>{t('addPhotoHint')}</small></span></button>}
          <button className="choice" onClick={() => setMode('text')}><Icon name="paste" size={24} /><span><b>{t('addText')}</b></span></button>
          <button className="choice" onClick={() => setMode('link')}><Icon name="link" size={24} /><span><b>{t('addLink')}</b></span></button>
          <button className="choice" onClick={() => setMode('free')}><Icon name="globe" size={24} /><span><b>{t('addFree')}</b><small>{t('addFreeHint')}</small></span></button>
          <AlsoShare />
          <input
            ref={file}
            type="file"
            hidden
            multiple
            accept={ACCEPT}
            onChange={(e) => void take(e.target.files)}
          />
          <input ref={camera} type="file" hidden accept="image/*" capture="environment" onChange={(e) => void take(e.target.files)} />
        </div>
      )}
      {mode === 'free' && <Gutenberg onClose={onClose} />}
      {mode === 'text' && (
        <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => { e.preventDefault(); void run(() => importText(text, title)); }}>
          <input className="field" placeholder={t('titleOptional')} aria-label={t('titleOptional')} value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea className="field" autoFocus required placeholder={t('textPlaceholder')} aria-label={t('addText')} value={text} onChange={(e) => setText(e.target.value)} />
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn main" disabled={busy || !text.trim()}>{t('create')}</button>
        </form>
      )}
      {mode === 'link' && (linkable ? (
        <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => { e.preventDefault(); void run(() => importLink(link)); }}>
          <input className="field" autoFocus required inputMode="url" autoCapitalize="none" placeholder={t('linkPlaceholder')} aria-label={t('addLink')} value={link} onChange={(e) => setLink(e.target.value)} />
          <p className="hint">{t('linkHint')}</p>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn main" disabled={busy || !link.trim()}>{busy ? <span className="spin" /> : t('create')}</button>
        </form>
      ) : (
        <>
          <p>{t('linkNeeds')}</p>
          <div className="row end"><button className="btn quiet" onClick={() => setMode('text')}>{t('addText')}</button><button className="btn main" onClick={() => { onClose(); go('/connect'); }}>{t('connect')}</button></div>
        </>
      ))}
    </Sheet>
  );
}
