import { useState, type ReactNode } from 'react';
import type { Shelf } from '../lib/filters';
import { genreName, langName, t as tr, useT, type Key } from '../lib/i18n';
import { toast } from '../lib/library';
import { ServerError, setView } from '../lib/server';
import { settings, useSettings } from '../lib/settings';
import { refreshServer, status } from '../lib/speech';
import { useStore } from '../lib/store';
import type { DocMeta, Group, LibraryView, ServerConfig, Sort } from '../lib/types';
import { decade, FORM } from './Filters';
import { Icon } from './icons';
import { Segmented, Sheet, Switch } from './kit';

export const PLAIN: LibraryView = { group: 'none', sort: 'recent', layout: 'covers' };
export const SORTS: Record<Sort, Key> = { recent: 'sortRecent', title: 'sortTitle', author: 'author', year: 'year' };
/** On the server nobody has begun a book nor put tags on it. */
const GROUPS: Record<Group, Key> = { none: 'groupNone', author: 'author', genre: 'genre', form: 'kind', decade: 'groupDecade', status: 'progress', tag: 'tags', lang: 'textLang' };
const THEIRS: Group[] = ['none', 'author', 'genre', 'form', 'decade', 'lang'];
const LAYOUTS: Record<LibraryView['layout'], Key> = { covers: 'layCovers', small: 'laySmall', list: 'layList' };

const NOTHING: Partial<Record<Group, Key>> = { author: 'noAuthor', genre: 'noGenre', decade: 'noYear', tag: 'noTag' };
function shelfName({ by, key }: Shelf, t: typeof tr): string {
  if (!key) return t(NOTHING[by] ?? 'noAuthor');
  return by === 'genre' ? genreName(key) : by === 'lang' ? langName(key) : by === 'form' ? t(FORM[key]) : by === 'status' ? t(key as Key) : by === 'decade' ? decade(Number(key), t) : key;
}

/** The books on their shelves, each one with its name. */
export function Shelves({ list, layout, first, children }: { list: Shelf[]; layout: LibraryView['layout']; first?: ReactNode; children: (d: DocMeta) => ReactNode }) {
  const t = useT();
  return (
    <ul className={layout === 'covers' ? 'grid' : `grid ${layout}`}>
      {first}
      {list.flatMap((s) => [
        ...(s.by === 'none' ? [] : [<li key={`g-${s.key}`} className="group"><h2 className="title">{shelfName(s, t)}</h2><small>{s.docs.length}</small></li>]),
        ...s.docs.map((d) => <Card key={`${s.key}-${d.id}`}>{children(d)}</Card>),
      ])}
    </ul>
  );
}
const Card = ({ children }: { children: ReactNode }) => children;

/** Everything at a glance, and one tap to change it. */
function Options<V extends string>({ title, label, value, options, onChange }: { title: string; label: string; value: V; options: [V, Key][]; onChange: (v: V) => void }) {
  const t = useT();
  return (
    <div className="facet">
      <h3>{title}</h3>
      <div className="chips" role="radiogroup" aria-label={label}>
        {options.map(([v, k]) => <button key={v} type="button" role="radio" aria-checked={v === value} className="chip" onClick={() => onChange(v)}>{t(k)}</button>)}
      </div>
    </div>
  );
}

function Picker({ of, value, groups, onChange }: { of: string; value: LibraryView; groups: Group[]; onChange: (v: LibraryView) => void }) {
  const t = useT();
  const set = (v: Partial<LibraryView>) => onChange({ group: value.group, sort: value.sort, layout: value.layout, ...v });
  return (
    <>
      <div className="facet">
        <h3>{t('layout')}</h3>
        <Segmented label={`${t('layout')}: ${of}`} value={value.layout} onChange={(layout) => set({ layout })} options={(Object.keys(LAYOUTS) as LibraryView['layout'][]).map((x) => ({ value: x, label: t(LAYOUTS[x]) }))} />
      </div>
      <Options title={t('groupBy')} label={`${t('groupBy')}: ${of}`} value={value.group} options={groups.map((g) => [g, GROUPS[g]])} onChange={(group) => set({ group })} />
      <Options title={t(value.group === 'none' ? 'sortBy' : 'sortIn')} label={`${t('sortBy')}: ${of}`} value={value.sort} options={Object.entries(SORTS) as [Sort, Key][]} onChange={(sort) => set({ sort })} />
    </>
  );
}

/** Next to the books it changes. */
export function ViewButton({ children }: { children: (close: () => void) => ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn" aria-label={t('howLooks')} aria-haspopup="dialog" onClick={() => setOpen(true)}><Icon name="view" size={19} /><span className="lbl">{t('howLooks')}</span></button>
      {open && children(() => setOpen(false))}
    </>
  );
}

/** How my library looks. */
export function MyView({ onClose }: { onClose: () => void }) {
  const t = useT();
  const mine = useSettings((x) => x.library);
  const catalog = useSettings((x) => x.catalog);
  const set = (v: Partial<typeof mine>) => settings.set((x) => ({ library: { ...x.library, ...v } }));
  return (
    <Sheet title={t('howLooks')} onClose={onClose}>
      <Picker of={t('mine')} value={mine} groups={Object.keys(GROUPS) as Group[]} onChange={set} />
      <div>
        <Switch label={t('showResume')} hint={t('showResumeHint')} checked={mine.resume} onChange={(resume) => set({ resume })} />
        {catalog && <Switch label={t('showTips')} hint={t('showTipsHint')} checked={mine.tips} onChange={(tips) => set({ tips })} />}
      </div>
    </Sheet>
  );
}

/** What its administrator has decided, or that of always. */
export const useTheirView = () => useStore(status, (x) => x.info?.library?.view) ?? PLAIN;

/** How everyone sees the library of the server. Only for its administrator. */
export function TheirView({ s, onClose }: { s: ServerConfig; onClose: () => void }) {
  const t = useT();
  const view = useTheirView();
  const set = (v: LibraryView) => void setView(s, v).then(refreshServer).catch((e) => toast(e instanceof ServerError && e.detail ? e.detail : t('p_unreachable'), 'error'));
  return (
    <Sheet title={t('libraryOf', { s: s.name })} onClose={onClose}>
      <p className="hint">{t('libraryOfHint')}</p>
      <Picker of={s.name} value={view} groups={THEIRS} onChange={set} />
    </Sheet>
  );
}
