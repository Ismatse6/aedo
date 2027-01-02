import { langName, uiLang, useT } from '../lib/i18n';
import { baseLang } from '../lib/lang';
import { library } from '../lib/library';
import { patchDoc } from '../lib/player';
import { settings, useSettings } from '../lib/settings';
import { resolveVoice, speaks, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { DocContent, DocMeta, FootMode } from '../lib/types';
import { Sheet, Switch } from './kit';

const MODES = ['off', 'other', 'same'] as const satisfies FootMode[];

/** Who reads the notes in a language. Only the narrators of the engine that is going to read the rest. */
function FootVoice({ lang, label }: { lang: string; label: string }) {
  const t = useT();
  const chosen = useSettings((s) => s.footVoices);
  const voices = useStore(status, (s) => s.voices);
  const engine = resolveVoice(lang)?.engine;
  const list = voices.filter((v) => v.engine === engine && speaks(v, lang));
  if (list.length < 2) return null;
  const now = chosen[lang];
  return (
    <label className="setrow">
      {label}
      <select className="field fit" value={list.some((v) => `${v.engine}|${v.id}` === now) ? now : ''} onChange={(e) => settings.set((s) => ({ footVoices: { ...Object.fromEntries(Object.entries(s.footVoices).filter(([l]) => l !== lang)), ...(e.target.value && { [lang]: e.target.value }) } }))}>
        <option value="">{t('footAuto')}</option>
        {list.map((v) => <option key={v.id} value={`${v.engine}|${v.id}`}>{v.name}</option>)}
      </select>
    </label>
  );
}

export function FeetSettings() {
  const t = useT();
  const s = useSettings((x) => x);
  const docs = useStore(library, (x) => x.docs);
  const langs = [...new Set([uiLang(), ...docs.map((d) => baseLang(d.tongue?.on ? d.tongue.to : d.lang))])];
  const mode = (key: 'footBooks' | 'footPapers') => (
    <label className="setrow">
      {t(key)}
      <select className="field fit" value={s[key]} onChange={(e) => settings.set({ [key]: e.target.value as FootMode })}>
        {MODES.map((m) => <option key={m} value={m}>{t(`foot_${m}`)}</option>)}
      </select>
    </label>
  );
  return (
    <section className="set">
      <h3>{t('footnotes')}</h3>
      {mode('footBooks')}
      {mode('footPapers')}
      <label className="setrow">
        {t('footWhen')}
        <select className="field fit" value={s.footWhen} onChange={(e) => settings.set({ footWhen: e.target.value as 'block' | 'sentence' })}>
          <option value="block">{t('footBlock')}</option>
          <option value="sentence">{t('footSentence')}</option>
        </select>
      </label>
      {langs.map((l) => <FootVoice key={l} lang={l} label={langs.length > 1 ? t('footVoiceIn', { l: langName(l) }) : t('footVoice')} />)}
      <Switch label={t('skipCites')} hint={t('skipCitesHint')} checked={s.skipCites} onChange={(skipCites) => settings.set({ skipCites })} />
      <p className="hint">{t('footHint')}</p>
    </section>
  );
}

/** Whether there is something to choose: it has notes, or nobody has looked for them yet. */
export const mayFeet = (d: DocMeta, c: DocContent) => !!c.feet || (!d.noted && ['pdf', 'epub', 'docx', 'odt', 'rtf'].includes(d.kind));

/** Those of the open document, when it is to be unlike the others. */
export function Feet({ d, has, onClose }: { d: DocMeta; has: boolean; onClose: () => void }) {
  const t = useT();
  const s = useSettings((x) => x);
  const usual = d.form === 'book' ? s.footBooks : s.footPapers;
  const option = (m: FootMode | undefined, label: string) => (
    <label className="option">
      <input type="radio" name="feet" checked={d.feet === m} onChange={() => void patchDoc(d.id, { feet: m })} />
      {label}
    </label>
  );
  return (
    <Sheet calm title={t('footnotes')} onClose={onClose}>
      {has ? (
        <>
          <div role="radiogroup" aria-label={t('footnotes')}>
            {option(undefined, t('footUsual', { m: t(`foot_${usual}`) }))}
            {MODES.map((m) => <div key={m}>{option(m, t(`foot_${m}`))}</div>)}
          </div>
          <FootVoice lang={baseLang(d.tongue?.on ? d.tongue.to : d.lang)} label={t('footVoice')} />
          <p className="hint">{t('footMore')}</p>
        </>
      ) : <p>{t('footOld')}</p>}
    </Sheet>
  );
}
