import { useEffect, useMemo, useRef, useState } from 'react';
import { getContent } from '../lib/db';
import { useT, type T } from '../lib/i18n';
import { library, newId, toast } from '../lib/library';
import { inFamily } from '../lib/family';
import { dropNote, inOrder, newNote, notes, notesOf, notesServer, readAt, saveNote, syncNotes, theirs } from '../lib/notes';
import { pageAt } from '../lib/pages';
import { goPlace, openDoc, pause, placed, play, player } from '../lib/player';
import { settings, useSettings, type Settings } from '../lib/settings';
import { isPrivate, shelf } from '../lib/shared';
import { status } from '../lib/speech';
import { Store, useStore } from '../lib/store';
import type { DocContent, DocMeta, Note, Stretch, TheirNote } from '../lib/types';
import { Avatar } from './Family';
import { Icon } from './icons';
import { Segmented, Sheet, Switch } from './kit';
import { go } from './router';

/** What is open: the notes of a book, one of them, or the question before deleting a book with notes. */
const open = new Store<{ list: string; note: Note | null; read: TheirNote | null; ask: { d: DocMeta; yes: () => void } | null }>({ list: '', note: null, read: null, ask: null });

export const showNotes = (doc: string) => open.set({ list: doc });
export const askWithNotes = (d: DocMeta, yes: () => void) => open.set({ ask: { d, yes } });

/** The voice waits while something is written, and goes on afterwards. */
let resume = false;
function hush() {
  resume ||= player.get().playing;
  if (player.get().playing) pause();
}
const goOn = () => {
  if (resume) void play();
  resume = false;
};
export const editNote = (note: Note) => {
  hush();
  open.set({ note });
};
export function openNote(id: string) {
  const mine = notes.get().list.find((n) => n.id === id);
  if (mine) return editNote(mine);
  const read = theirs.get().list.find((n) => n.id === id);
  if (!read) return;
  hush();
  open.set({ read });
}
export const writeNote = (doc: string, place?: Stretch, quote?: string) => {
  const open = !!inFamily()?.noteOpen && !!readAt(library.get().docs.find((x) => x.id === doc));
  editNote({ ...newNote(doc, place && player.get().doc?.id === doc ? placed(place) : place, quote), ...(open && { open }) });
};

/** Notes are also on a server, for my other devices. */
const carried = (s: Settings) => s.servers.some((x) => x.sync);

export const howMany = (n: number, t: T) => (n === 1 ? t('oneNote') : t('nNotes', { n }));

export function Notes() {
  const s = useStore(open, (x) => x);
  return (
    <>
      {s.list && <List key={s.list} id={s.list} />}
      {s.note && <Editor key={s.note.id} note={s.note} />}
      {s.read && <Read note={s.read} />}
      {s.ask && <Ask {...s.ask} />}
    </>
  );
}

function Editor({ note }: { note: Note }) {
  const t = useT();
  // Another device may change it, or take it away, while it is open here.
  const now = useStore(notes, (s) => s.list.find((n) => n.id === note.id));
  const [old] = useState(!!now);
  const was = useRef(old);
  if (now) was.current = true;
  const base = now ?? note;
  useStore(shelf, (s) => s.books);
  const d = useStore(library, (s) => s.docs.find((x) => x.id === note.doc));
  const family = useSettings(inFamily);
  const synced = useSettings(carried);
  const server = notesServer(d);
  // Writing a note never uploads a book: if the others cannot get to it, there is nothing to choose.
  const where = family && readAt(d);
  // From here the others cannot get to it, but perhaps from another device of mine. It can be closed from any of them.
  const elsewhere = !!base.open && synced && !server && !where;
  // Only what the person does here. The rest is what the note says now.
  const [draft, setDraft] = useState<{ text: string; /** What the note said, whether it was open, and since when, as it was begun. */ from: string; open: boolean; since: number }>();
  const [chosen, choose] = useState<{ open: boolean; on: string; since: number }>();
  const text = draft?.text ?? base.text;
  // Who can read it is said of the words in front. What another device opens, or writes, in the meantime is something else.
  const on = draft ? draft.from : base.text;
  const since = base.shown ?? base.at;
  const pick = chosen && (!chosen.open || (chosen.on === on && (base.open || chosen.since === since))) ? chosen.open : undefined;
  const show = (open: boolean) => choose({ open, on, since });
  const shown = pick ?? (!!base.open && (!draft || (draft.open && draft.since === since)));
  const [name, setName] = useState(settings.get().noteName);
  // However it is closed, what is written stays written.
  const keep = () => {
    if (shown && !family && name.trim() !== settings.get().noteName) settings.set({ noteName: name.trim() });
    // Without a change, a note that was closed or deleted on another device stays that way.
    if (!draft && (pick === undefined || !now)) return;
    // Deleted on another device while it was being written here: what is written stays, as a note of its own that only I read.
    if (!now && was.current) {
      if (draft) void saveNote({ ...newNote(note.doc, note.place, note.quote), text });
      return setDraft(undefined);
    }
    // Both wrote at the same time: nothing that someone has written is lost.
    if (draft && now && now.text !== draft.from && now.text !== text.trim()) void saveNote({ ...now, id: newId(), open: undefined, shown: undefined });
    void saveNote({ ...base, text, open: shown || undefined });
    setDraft(undefined);
    choose(undefined);
  };
  const write = (v: string) => setDraft({ from: base.text, open: !!base.open, since, ...draft, text: v });
  const close = () => {
    open.set({ note: null });
    keep();
    goOn();
  };
  // The phone may close the app while it is out of sight.
  const latest = useRef(keep);
  latest.current = text.trim() ? keep : () => {};
  useEffect(() => {
    const away = () => document.visibilityState === 'hidden' && latest.current();
    document.addEventListener('visibilitychange', away);
    return () => document.removeEventListener('visibilitychange', away);
  }, []);
  return (
    <Sheet title={t(note.place ? 'note' : 'bookNote')} onClose={close} calm={old}>
      {note.quote && <blockquote className="cite">{note.quote}</blockquote>}
      <textarea className="field jotted" rows={5} maxLength={100000} aria-label={t(note.place ? 'note' : 'bookNote')} placeholder={t(note.place ? 'noteText' : 'noteBookText')} value={text} onChange={(e) => write(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && close()} />
      {server && !family && <Switch label={t('noteShare')} hint={t('noteShareHint', { s: server.name })} checked={shown} onChange={show} />}
      {elsewhere && <Switch label={t('noteShare')} hint={t('noteElsewhere')} checked={shown} onChange={show} />}
      {family && !where && !elsewhere && d && !isPrivate(d) && <p className="hint">{t('noteOnlyMine', { s: family.name })}</p>}
      {family && where && (
        <div className="whosees">
          <span>{t('noteWho')}</span>
          <Segmented label={t('noteWho')} value={shown ? 'all' : 'me'} onChange={(v) => show(v === 'all')} options={[{ value: 'me', label: t('seeMe') }, { value: 'all', label: t('theFamily') }]} />
          <p className="hint">{shown ? t(where === 'book' ? 'noteFamilyHint' : 'noteProfileHint', { s: family.name, p: family.me!.name }) : t(synced ? 'noteMineSync' : 'noteMine')}</p>
        </div>
      )}
      {server && !family && shown && <label className="label">{t('noteName')}<input className="field sign" value={name} maxLength={60} autoComplete="given-name" onChange={(e) => setName(e.target.value)} /></label>}
      <div className="row end">
        {now && <button className="btn quiet danger" onClick={() => { open.set({ note: null }); void dropNote(base); goOn(); }}>{t('del')}</button>}
        <button className="btn main" onClick={close}>{t('save')}</button>
      </div>
    </Sheet>
  );
}

function Read({ note: was }: { note: TheirNote }) {
  const t = useT();
  const now = useStore(theirs, (s) => s.list.find((n) => n.id === was.id && n.who === was.who));
  const note = now ?? was;
  const close = () => {
    open.set({ read: null });
    goOn();
  };
  // Whoever wrote it no longer lets it be read.
  useEffect(() => void (now || close()), [!now]);
  return (
    <Sheet title={t('noteOf', { p: note.by || t('someone') })} onClose={close}>
      {note.quote && <blockquote className="cite theirs">{note.quote}</blockquote>}
      <p className="written">{note.text}</p>
    </Sheet>
  );
}

function Item({ n, page, mine, onGo }: { n: Note | TheirNote; page?: number; mine: boolean; onGo: () => void }) {
  const t = useT();
  const family = useSettings(inFamily);
  const by = !mine && (n as TheirNote);
  const seen = useStore(library, (s) => mine && !!readAt(s.docs.find((d) => d.id === (n as Note).doc)));
  return (
    <li className={mine ? 'slip' : 'slip theirs'}>
      <button className="what" onClick={() => openNote(n.id)}>
        {n.quote && <q>{n.quote}</q>}
        <span className="written">{n.text}</span>
      </button>
      {(n.place || !mine || ((n as Note).open && seen)) && (
        <div className="where">
          {n.place && <button className="linkish" onClick={onGo}>{t('noteGo')}{page ? ` · ${t('pageN', { n: page })}` : ''}</button>}
          {!mine ? <small className="by">{by && by.who && <Avatar id={by.who} name={by.by} />}{(n as TheirNote).by || t('someone')}</small> : (n as Note).open && seen && <small>{t(family ? 'noteInFamily' : 'noteShared')}</small>}
        </div>
      )}
    </li>
  );
}

function List({ id }: { id: string }) {
  const t = useT();
  const synced = useSettings(carried);
  const d = useStore(library, (s) => s.docs.find((x) => x.id === id));
  const all = useStore(notes, (s) => s.list);
  const others = useStore(theirs, (s) => s);
  useStore(shelf, (s) => s.books);
  const changes = useStore(status, (s) => s.info?.changes);
  useEffect(() => void syncNotes(id), [id, changes]);
  const [content, setContent] = useState<DocContent | null>(player.get().doc?.id === id ? player.get().content : null);
  useEffect(() => {
    if (!content) void getContent(id).then((c) => c && setContent(c));
  }, [id]);
  const mine = useMemo(() => notesOf(id, all), [id, all]);
  const close = () => open.set({ list: '' });
  if (!d) return null;
  const his = others.doc === id && notesServer(d) ? others.list : [];
  const list = inOrder<Note | TheirNote>([...mine, ...his]);
  const onGo = (p: Stretch) => async () => {
    close();
    go(`/read/${id}`);
    if (await openDoc(id)) goPlace(p);
  };
  const item = (n: Note | TheirNote) => (
    <Item key={n.id} n={n} mine={!('by' in n)} page={n.place && content ? pageAt(d, content, n.place.chapter, n.place) : undefined} onGo={n.place ? onGo(n.place) : close} />
  );
  const general = list.filter((n) => !n.place);
  const placed = list.filter((n) => n.place);
  return (
    <Sheet wide calm title={t('notes')} onClose={close}>
      <section className="facet">
        {(general.length > 0 || placed.length > 0) && <h3>{t('bookNotes')}</h3>}
        {general.length > 0 && <ul className="slips">{general.map(item)}</ul>}
        {!list.length && <p>{t('notesNone')}</p>}
        <button className="btn start" onClick={() => writeNote(id)}><Icon name="pencil" size={18} />{t('bookNoteAdd')}</button>
      </section>
      {placed.length > 0 && (
        <section className="facet">
          <h3>{t('inBook')}</h3>
          <ul className="slips">{placed.map(item)}</ul>
        </section>
      )}
      <p className="hint">{t(mine.some((n) => n.open) && (readAt(d) || synced) ? 'notesOpen' : synced ? 'notesSync' : 'notesPrivate')}</p>
      {mine.length > 0 && content && (
        <div className="row sticky">
          <button className="btn main grow" onClick={() => void word(d, content, mine, t)}><Icon name="file" size={19} />{t('toWord')}</button>
        </div>
      )}
    </Sheet>
  );
}

async function word(d: DocMeta, c: DocContent, list: Note[], t: T) {
  try {
    await (await import('../lib/word')).exportNotes(d, c, list);
  } catch (e) {
    console.error(e);
    toast(t('wordFailed'), 'error');
  }
}

function Ask({ d, yes }: { d: DocMeta; yes: () => void }) {
  const t = useT();
  const n = notesOf(d.id).length;
  const synced = useSettings(carried);
  const close = () => open.set({ ask: null });
  return (
    <Sheet title={t('delNotes')} onClose={close}>
      <p>{t(synced ? 'delNotesSync' : 'delNotesBody', { t: d.title, n: howMany(n, t) })}</p>
      <div className="row end wrap">
        <button className="btn quiet" onClick={close}>{t('cancel')}</button>
        <button className="btn" onClick={() => void getContent(d.id).then((c) => c && word(d, c, notesOf(d.id), t))}>{t('toWord')}</button>
        <button className="btn main" onClick={() => { close(); yes(); }}>{t('del')}</button>
      </div>
    </Sheet>
  );
}

/** The sticky note that is always at hand. It goes on the sentence being read, or on the words selected. */
export function Jot({ sel, place }: { sel: { place: Stretch; quote: string } | null; place: () => { place: Stretch; quote: string } | null }) {
  const t = useT();
  const held = useRef(sel);
  const label = t(sel ? 'noteSelection' : 'noteHere');
  return (
    <button
      type="button"
      className={sel ? 'jot sel' : 'jot'}
      aria-label={label}
      title={label}
      // Tapping here takes the selection away before the click arrives.
      onPointerDown={() => (held.current = sel)}
      onClick={() => {
        const s = held.current ?? sel ?? place();
        held.current = null;
        getSelection()?.removeAllRanges();
        if (s) writeNote(player.get().doc!.id, s.place, s.quote);
      }}
    >
      <Icon name="note" />
      {sel && <span>{t('note')}</span>}
    </button>
  );
}

