import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';

export const SERVER = 'http://localhost:7333';

/** A silent WAV of the given length: enough for the browser to "play" it. */
export function wav(seconds: number): Buffer {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

export interface Fake {
  spoken: { text: string; voice: string; lang: string; priority: number }[];
  seconds: number;
  /** What it brings when the link is that of a file, and the links it has been asked for. */
  file: object | null;
  links: string[];
  /** A real recording for every sentence, instead of silence. */
  sound: Buffer | null;
  fail: number;
  /** Sentences with this text always fail. */
  mute: string;
  delay: number;
  /** Extra addresses the server says it has. */
  addresses: string[];
  /** The engine left the graphics card. */
  resting: boolean;
  /** Text on each scanned page, and how the reader is. */
  pages: string[][];
  reader: 'available' | 'installing' | 'installed' | null;
  /** Makes whole books on its own. The orders it has, and how many sentences it hands over each time. */
  batch: boolean;
  orders: Record<string, { tag: string; voice: string; lines: [string, string, number, string?][] }>;
  bundle: number;
  /** The books it keeps for everyone. Null in an older server. The same object may serve several devices. */
  shelf: Shelf | null;
  home: Home | null;
  /** What each person carries between their devices. Null in an older server. */
  sync: Carry | null;
  /** Older: whatever is uploaded is for everyone. */
  open: boolean;
  /** Nobody answers. */
  down: boolean;
  devices: { id: string; name: string; created: number; seen: number; me: boolean }[];
  /** Another computer that says it is this one, without its keys. */
  stranger: boolean;
  /** What only its administrator is told. */
  arrivals: { id: string; name: string; by: string; created: number }[];
  update: string | null;
  /** The languages it translates into. Null in an older server; empty when it has no model yet. */
  turns: string[] | null;
  /** The translations it has been asked for, how many paragraphs it hands over each time, and how long each part takes. */
  chores: Record<string, { tag: string; lang: string; at: [number, number]; whole: boolean; blocks: [number, number, string][]; made: [number, number, string][] }>;
  turned: number;
  turnDelay: number;
  /** How many paragraphs ahead of the reading it goes, unless it is asked for all of it. */
  turnAhead: number;
  /** Why it cannot translate. */
  turnError: string | null;
  /** It recognises the characters of a novel: those there are, who tells it, and how sure it is of each speech. */
  cast: { people: { id: number; name: string; others: string[]; gender: 'f' | 'm'; age: number; about: string }[]; narrator?: number | null; doubt?: string } | null;
  /** The analyses it has been asked for. */
  novels: Record<string, { tag: string; at: [number, number]; people?: unknown[]; who?: unknown[]; blocks: [number, number, [number | null, string][]][]; made: unknown[] }>;
  /** It has no graphics card. */
  cpu?: boolean;
  /** How its graphics card is. Null in an older server, that does not tell. */
  card: { paused: boolean; parts: object[]; jobs: object[]; listening: number; others: number } | null;
  /** What would happen with each kind of job. */
  plans: Record<string, { fits: boolean; why?: 'voice' | 'others'; ways?: object[]; ahead?: number }>;
  /** What its jobs are doing, and the seconds they have left. */
  doing: string;
  left: number | null;
  /** Every header with which it was called. */
  heard: string[];
}

/** The answer to a signature made with the key `tok`, as `keys.py` gives it. */
function proofOf(method: string, url: string, header: string): string | null {
  const m = /^Aedo ([0-9a-f]{16})\.(\d+)\.([0-9a-f]+)\.([0-9a-f]{64})$/.exec(header);
  if (!m) return null;
  const digest = createHash('sha256').update('tok').digest('hex');
  const mac = (s: string) => createHmac('sha256', digest).update(s).digest('hex');
  const u = new URL(url);
  return mac([method, decodeURIComponent(u.pathname), u.search.slice(1), m[2], m[3]].join('\n')) === m[4] ? mac(`yes\n${m[4]}`) : null;
}

/** The people of the house. The same object serves all their devices. */
export interface Home {
  use: string;
  chosen: boolean;
  /** This device is the owner's. */
  owner: boolean;
  rev: number;
  people: { id: string; name: string; color: number }[];
  who: Record<string, string>;
  shown: Record<string, Record<string, object[]>>;
  /** Devices that say they are of someone who already had another, and that nobody has confirmed. */
  unsure: string[];
  /** The people who administer it. */
  admins: string[];
}
export const homeOf = (o: Partial<Home> = {}): Home => ({ use: 'family', chosen: true, owner: true, rev: 1, people: [], who: {}, shown: {}, unsure: [], admins: [], ...o });

/** One group of devices is enough here: the real rules are tested in the server. */
export interface Carry {
  rev: number;
  /** How long it takes to answer whoever turns it on or off, once it is done. */
  slow?: number;
  on: { id: string; name: string }[];
  asks: { id: string; name: string }[];
  books: Record<string, { rev: number; from: string; stop?: { at: number; by: string }; marks: Record<string, { id: string; at: number }>; notes: Record<string, { id: string; at: number; edited: number; shown: number; open?: boolean }>; gone: Record<string, number> }>;
}
export const carry = (): Carry => ({ rev: 0, on: [], asks: [], books: {} });

export interface Shelf {
  rev: number;
  /** In bytes. Each book takes 1 GB. */
  limit?: number;
  view?: object | null;
  /** Who uploads, and how many a day. */
  rules?: { who: 'all' | 'some'; day: number | null; may: string[] };
  /** What each person has uploaded today. */
  today?: Record<string, number>;
  books: Record<string, { card: Record<string, unknown>; chapters: unknown[]; parts: string[]; files: Record<string, Buffer>; /** The device that uploaded it. */ from?: string; /** Only its person sees it. */ private?: boolean; twin?: string; /** Of each device. */ notes?: Record<string, { name: string; notes: object[] }> }>;
}

/** A voice server that lives inside the test. */
export async function fakeServer(page: Page, o: Partial<Fake> = {}, base = SERVER): Promise<Fake> {
  const f: Fake = { spoken: [], file: null, links: [], sound: null, seconds: 0.4, fail: 0, mute: '', delay: 0, resting: false, pages: [], reader: null, batch: true, orders: {}, bundle: 5, shelf: null, home: null, sync: null, open: false, down: false, stranger: false, arrivals: [], update: null, turns: null, cast: null, novels: {}, chores: {}, turned: 3, turnDelay: 0, turnAhead: Infinity, turnError: null, card: null, plans: {}, doing: 'working', left: null, heard: [], addresses: [], devices: [{ id: 'd1', name: 'Este', created: 1766600000, seen: 1766600000, me: true }], ...o };
  const me = randomUUID();
  const mySync = () => {
    const s = f.sync!;
    const state = s.on.some((d) => d.id === me) ? 'on' : s.asks.some((d) => d.id === me) ? 'waiting' : 'off';
    const rev = Math.max(0, ...Object.values(s.books).map((b) => (b.from === me ? 0 : b.rev)));
    return { state, ...(state === 'on' && { rev, asks: s.asks.map((d) => ({ device: d.id, name: d.name })) }) };
  };
  const person = (d: string) => f.home?.people.find((p) => p.id === f.home!.who[d]);
  const sure = (d: string) => !f.home?.unsure.includes(d);
  const yours = (from?: string) => from === me || (!!from && !!person(me) && person(from) === person(me) && sure(me));
  const seen = () => Object.entries(f.shelf?.books ?? {}).filter(([, b]) => !b.private || yours(b.from));
  const open = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': 'X-Aedo-Proof' };
  const stamp = () => JSON.stringify([f.home?.use, f.home?.chosen, f.home?.owner, f.home?.rev, f.shelf?.rev, f.shelf?.limit, f.shelf?.view, f.shelf?.rules, f.shelf?.today, f.arrivals, f.sync && mySync()]);
  const count = () => f.shelf?.today?.[person(me)?.id ?? ''] ?? 0;
  const upload = () => {
    const r = f.shelf?.rules ?? { who: 'all', day: null, may: [] };
    const all = f.home?.owner || r.who === 'all';
    return { may: all || r.may.includes(person(me)?.id ?? ''), day: r.day, left: f.home?.owner || r.day === null ? null : Math.max(0, r.day - count()) };
  };
  const engine = { id: 'kokoro', name: 'Kokoro', tagline: '', description: 'Ligero', state: 'ready', fits: true, recommended: true, needs_gpu: false, vram_mb: 0, disk_mb: 800, license: 'Apache 2.0', languages: ['es', 'en'] };
  const big = { ...engine, id: 'qwen', name: 'Homero', state: 'available', fits: true, recommended: false, vram_mb: 5200, disk_mb: 11000 };
  await page.route(`${base}/**`, async (r) => {
    const q = r.request();
    const path = new URL(q.url()).pathname;
    if (f.down) return r.abort();
    f.heard.push(JSON.stringify(q.headers()));
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: open });
    const proof = proofOf(q.method(), q.url(), q.headers().authorization ?? '');
    const cors = { ...open, ...(proof && !f.stranger && { 'X-Aedo-Proof': proof }) };
    const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/health') return json(r, { app: 'aedo', id: 'srv1', name: 'Torre', version: '0.1.0', local: true, signs: true });
    if (path === '/api/pair/local') return json(r, { token: 'tok', server_id: 'srv1' });
    if (path === '/api/pair') return q.postDataJSON().code === 'BCDF-2345' ? json(r, { token: 'tok', server_id: 'srv1' }) : json(r, { detail: 'no' }, 403);
    if (!proof) return json(r, { detail: 'no', signs: true }, 401);
    const ocr = f.reader ? { ...engine, id: 'ocr', state: f.reader } : undefined;
    if (path.startsWith('/api/engines/') && !path.endsWith('/kokoro/load') && f.home?.owner === false) return json(r, { detail: 'Solo el administrador.' }, 409);
    if (path === '/api/engines/ocr/install') {
      f.reader = 'installing';
      setTimeout(() => (f.reader = 'installed'), 600);
      return json(r, { ...ocr, state: 'installing' });
    }
    if (path === '/api/ocr') {
      const lines = f.pages.shift() ?? [];
      return json(r, { width: 1000, height: 1400, lines: lines.map((text, i) => ({ text, x: 100, y: 100 + i * 40, w: text.length * 10, h: 30 })) });
    }
    if (path.startsWith('/api/engines/kokoro/')) f.resting = path.endsWith('unload');
    Object.assign(engine, { state: f.resting ? 'installed' : 'ready', vram_mb: 5200 });
    if (path.startsWith('/api/engines/')) return json(r, engine);
    if (path === '/api/changes') {
      const seen = new URL(q.url()).searchParams.get('seen');
      for (let i = 0; i < 100 && stamp() === seen && !f.down && !page.isClosed(); i++) await new Promise((x) => setTimeout(x, 100));
      return f.down ? r.abort().catch(() => {}) : json(r, { changes: stamp() }).catch(() => {});
    }
    if (path === '/api/info') return json(r, { name: 'Torre', version: '0.1.0', device: f.cpu ? { name: 'Procesador', kind: 'cpu', vram_total_mb: 0, vram_used_mb: 0 } : { name: 'RTX 5080', kind: 'cuda', vram_total_mb: 16384, vram_used_mb: 5200 }, engines: [big, engine], ocr, default_engine: 'kokoro', ...(f.arrivals.length && { arrivals: f.arrivals }), ...(f.update && { update: f.update, owner: true }), ...(f.cast && { cast: true }), ...(f.turns && { translate: f.turns, texts: [{ ...engine, id: 'hermes', name: 'Hermes', state: f.turns.length ? 'installed' : 'available', recommended: true }] }), ...(f.batch && { batch: true }), ...(f.card && { card: true, paused: f.card.paused }), ...((f.shelf || f.home || f.sync) && { changes: stamp() }), ...(f.sync && { sync: mySync() }), ...(f.home && { use: f.home.use, chosen: f.home.chosen, owner: f.home.owner, manage: f.home.owner || f.home.use !== 'anonymous', ...(f.home.use === 'family' && { family: { rev: f.home.rev, apart: true, me: person(me) ? { ...person(me), sure: sure(me) } : null } }) }), ...(f.shelf && { library: { ...(!f.open && { private: true, view: f.shelf.view ?? null, upload: upload() }), ...(f.home?.owner && { hidden: { books: Object.values(f.shelf.books).filter((b) => b.private).length, used: Object.values(f.shelf.books).filter((b) => b.private).length * 1e9 } }), books: seen().length, rev: f.shelf.rev, notes: true, used: Object.keys(f.shelf.books).length * 1e9, limit: f.shelf.limit ?? 100e9, free: 800e9 } }), addresses: [SERVER, ...f.addresses] });
    if (path === '/api/card' && f.card) {
      if (q.method() === 'POST' && f.home?.owner === false) return json(r, { detail: 'Solo el administrador.' }, 409);
      if (q.method() === 'POST') f.card.paused = q.postDataJSON().paused;
      const { paused, parts, jobs, listening, others } = f.card;
      // What works with text leaves the card when it stops.
      const here = parts.filter((p) => !(paused && (p as { kind: string }).kind === 'text') && !(f.resting && (p as { kind: string }).kind === 'voice'));
      return json(r, { name: 'RTX 5080', kind: 'cuda', total_mb: 16384, used_mb: here.reduce((n, p) => n + (p as { mb: number }).mb, others), others_mb: others, known: true, parts: here, jobs: jobs.map((j) => ({ ...j, ...(paused && { state: 'paused', left: null }) })), listening, paused });
    }
    if (path.startsWith('/api/plan/') && f.card) {
      const kind = path.split('/')[3];
      const usual = { how: null, name: kind === 'voice' ? 'Kokoro' : 'Hermes', mb: kind === 'voice' ? 0 : 7400, pace: kind === 'cast' ? 0.1 : kind === 'voice' ? 4 : 10, sure: true };
      return json(r, { loaded: false, why: null, total_mb: 16384, used_mb: 5200, ways: [usual], ahead: 0, paused: f.card.paused, ...(f.plans[kind] ?? { fits: true }) });
    }
    if (path === '/api/voices')
      return json(r, { voices: [
        { engine: 'kokoro', id: 'ef_dora', name: 'Dora', lang: 'es', native: true, gender: 'f' },
        { engine: 'kokoro', id: 'em_alex', name: 'Álex', lang: 'es', native: true, gender: 'm' },
        { engine: 'kokoro', id: 'af_heart', name: 'Heart', lang: 'en-US', native: true, gender: 'f' },
      ], cast: f.cast ? [
        { engine: 'kokoro', id: 'ef_dora', of: 'ef_dora', name: 'Dora', lang: 'es', native: true, gender: 'f', hz: 180, ages: [2, 1] },
        { engine: 'kokoro', id: 'ef_dora~120', of: 'ef_dora', name: 'Dora, muy aguda', lang: 'es', native: true, gender: 'f', hz: 216, ages: [1] },
        { engine: 'kokoro', id: 'em_alex', of: 'em_alex', name: 'Álex', lang: 'es', native: true, gender: 'm', hz: 120, ages: [2, 3] },
        { engine: 'kokoro', id: 'em_alex~90', of: 'em_alex', name: 'Álex, más grave', lang: 'es', native: true, gender: 'm', hz: 108, ages: [3] },
      ] : [] });
    if (path === '/api/pair/new') return json(r, { code: 'BCDF-2345', link: `${SERVER}/#/pair?code=BCDF-2345`, svg: '<svg viewBox="0 0 1 1"/>', expires: 0 });
    if (path === '/api/devices') return json(r, { devices: f.devices });
    if (path.startsWith('/api/devices/')) f.arrivals = f.arrivals.filter((d) => !path.endsWith(d.id));
    if (path.startsWith('/api/devices/') && q.method() === 'POST') return json(r, { ok: true });
    if (path.startsWith('/api/devices/') && q.method() === 'DELETE') {
      f.devices = f.devices.filter((d) => !path.endsWith(d.id));
      return json(r, { ok: true });
    }
    if (path === '/api/extract') f.links.push(q.postDataJSON().url);
    if (path === '/api/extract' && f.file) return json(r, f.file);
    if (path === '/api/extract') return json(r, { url: 'https://ejemplo.com/a', html: '<html lang="es"><head><title>El faro</title></head><body><nav>Menú que no se lee</nav><article><h1>El faro</h1>' + '<p>El faro de la isla llevaba apagado muchos años cuando llegó la nueva farera con su maleta.</p>'.repeat(8) + '</article></body></html>' });
    if (path.startsWith('/api/batch/') && f.batch) {
      const [, , , name, from] = path.split('/');
      if (q.method() === 'DELETE') delete f.orders[name];
      if (q.method() === 'POST') f.orders[name] = q.postDataJSON();
      if (q.method() !== 'GET') return json(r, { ok: true });
      const o = f.orders[name];
      if (!o) return json(r, { detail: 'no' }, 404);
      if (f.delay) await new Promise((x) => setTimeout(x, f.delay));
      const some = o.lines.slice(Number(from), Number(from) + f.bundle);
      const next = Number(from) + some.length;
      const clips = some.map(([, text, pause]) => (f.mute && text.includes(f.mute) ? Buffer.alloc(0) : (f.sound ?? wav(f.seconds + pause))));
      const head = Buffer.from(JSON.stringify({ tag: o.tag, total: o.lines.length, ready: next, next, error: null, items: some.map(([key], i) => [key, clips[i].length, f.seconds]) }));
      const n = Buffer.alloc(4);
      n.writeUInt32BE(head.length);
      return r.fulfill({ headers: cors, contentType: 'application/octet-stream', body: Buffer.concat([n, head, ...clips]) }).catch(() => {});
    }
    if (path.startsWith('/api/text/c.') && f.cast) {
      const [, , , name, from] = path.split('/');
      if (q.method() === 'DELETE') return delete f.novels[name], json(r, { ok: true });
      if (q.method() === 'POST' && !from) {
        const o = q.postDataJSON();
        f.novels[name] = { ...o, made: [] };
        return json(r, { total: 1 });
      }
      const o = f.novels[name];
      if (!o) return json(r, { detail: 'no' }, 404);
      if (from === 'at') return Object.assign(o, q.postDataJSON()), json(r, { ok: true });
      if (f.turnDelay) await new Promise((x) => setTimeout(x, f.turnDelay));
      // Each speech is of whoever is named in its paragraph, and otherwise of nobody known.
      const { people, narrator = null, doubt } = f.cast;
      const known = new Set((o.who as [number, number, number[]][] | undefined)?.map((x) => `${x[0]}:${x[1]}`));
      const all: unknown[] = [...(o.people ? [] : [['people', people, narrator]])];
      for (const [c, b, parts] of o.blocks) {
        const turns = new Set(parts.filter((p) => p[0] !== null).map((p) => p[0]));
        const told = parts.filter((p) => p[0] === null).map((p) => p[1]).join('');
        const who = people.find((p) => told.includes(p.name))?.id ?? -2;
        if (turns.size && !known.has(`${c}:${b}`)) all.push(['who', c, b, [...turns].map(() => [who, doubt && parts.some((p) => p[1].includes(doubt)) ? 0 : 1])]);
      }
      const items = f.turnError ? [] : all.slice(Number(from), Number(from) + f.turned);
      const next = Number(from) + items.length;
      return json(r, { tag: o.tag, total: all.length, done: next, next, over: !f.turnError && next >= all.length, state: f.card?.paused ? 'paused' : f.doing, left: f.left, mark: String(next), error: f.turnError, items }).catch(() => {});
    }
    if (path.startsWith('/api/text/') && f.turns) {
      const [, , , name, from] = path.split('/');
      if (q.method() === 'DELETE') return delete f.chores[name], json(r, { ok: true });
      if (q.method() === 'POST' && !from) return (f.chores[name] = { ...q.postDataJSON(), made: [] }), json(r, { total: 1 });
      const o = f.chores[name];
      if (!o) return json(r, { detail: 'no' }, 404);
      if (from === 'at') return Object.assign(o, q.postDataJSON()), json(r, { ok: true });
      if (f.turnDelay) await new Promise((x) => setTimeout(x, f.turnDelay));
      const left = o.blocks.filter((b) => !o.made.includes(b));
      const ahead = left.filter(([c, b]) => c > o.at[0] || (c === o.at[0] && b >= o.at[1]));
      if (!f.turnError) o.made.push(...(o.whole || f.turnAhead === Infinity ? [...ahead, ...left.filter((b) => !ahead.includes(b))] : ahead.filter((b) => b[1] < o.at[1] + f.turnAhead)).slice(0, f.turned));
      for (let i = 0; i < 20 && o.made.length <= Number(from) && !f.turnError; i++) await new Promise((x) => setTimeout(x, 50));
      const items = o.made.slice(Number(from)).map(([c, b, text]) => [c, b, text.replace(/(^|[.?!…] )(\p{Lu})/gu, `$1${o.lang.toUpperCase()} $2`)]);
      return json(r, { tag: o.tag, total: 1, done: 1, next: Number(from) + items.length, over: o.made.length === o.blocks.length, state: f.card?.paused ? 'paused' : f.doing, left: f.left, mark: '', error: f.turnError, items }).catch(() => {});
    }
    if (path === '/api/uploads' && f.shelf && f.home) {
      const now = (f.shelf.rules ??= { who: 'all', day: null, may: f.home.people.map((p) => p.id) });
      if (q.method() === 'POST') {
        const { id, may, ...rest } = q.postDataJSON();
        f.shelf.rules = { ...now, ...rest, ...(id && { may: may ? [...now.may, id] : now.may.filter((x) => x !== id) }) };
      }
      const { who, day, may } = f.shelf.rules!;
      return json(r, { who, day, people: f.home.people.map((p) => ({ ...p, admin: f.home!.admins.includes(p.id), may: who === 'all' || may.includes(p.id), today: f.shelf!.today?.[p.id] ?? 0 })) });
    }
    if (path === '/api/sync' && f.sync) {
      const c = f.sync;
      if (q.method() === 'POST') {
        const b = q.postDataJSON() as { on?: boolean; join?: string; device?: string; yes?: boolean };
        const mine = { id: me, name: `Aparato ${c.on.length + 1}` };
        if (b.on) (b.join ? c.asks : c.on).push(mine);
        else if (b.on === false) c.on = c.on.filter((d) => d.id !== me);
        else {
          const d = c.asks.find((x) => x.id === b.device)!;
          c.asks = c.asks.filter((x) => x !== d);
          if (b.yes) c.on.push(d);
        }
      }
      if (c.slow && q.method() === 'POST') await new Promise((res) => setTimeout(res, c.slow));
      const inside = mySync().state === 'on';
      const list = c.on.map((d) => ({ device: d.id, name: d.name, me: d.id === me }));
      return json(r, { ...mySync(), devices: inside ? list : [], groups: !inside && list.length ? [{ id: 'g1', devices: list }] : [] });
    }
    if (path === '/api/sync/books' && f.sync) {
      const c = f.sync;
      if (mySync().state !== 'on') return json(r, { detail: 'No está activada.' }, 409);
      const b = q.postDataJSON() as { since: number; want: string[]; books: Record<string, { stop?: { at: number }; marks?: { id: string; at: number }[]; notes?: { id: string; at: number; edited: number; shown: number; open?: boolean }[]; gone?: Record<string, number> }> };
      const news = Object.keys(c.books).filter((k) => c.books[k].rev > b.since);
      for (const [k, x] of Object.entries(b.books)) {
        const old = (c.books[k] ??= { rev: 0, from: me, marks: {}, notes: {}, gone: {} });
        const was = JSON.stringify(old);
        if (x.stop && x.stop.at > (old.stop?.at ?? -1)) old.stop = { ...x.stop, by: c.on.find((d) => d.id === me)!.name };
        Object.assign(old.gone, x.gone);
        for (const m of x.marks ?? []) old.marks[m.id] ??= m;
        for (const n of x.notes ?? []) {
          const o = old.notes[n.id];
          const who = o && o.shown > n.shown ? o : n;
          const text = o && o.edited >= n.edited ? o : n;
          old.notes[n.id] = { ...text, shown: who.shown, open: who.open && (text === who || text.open || o?.edited === n.edited) };
        }
        for (const [id, at] of Object.entries(old.gone)) {
          if (old.marks[id]?.at <= at) delete old.marks[id];
          if (old.notes[id]?.edited <= at) delete old.notes[id];
        }
        if (JSON.stringify(old) !== was) Object.assign(old, { rev: ++c.rev, from: me });
      }
      const out = new Set([...b.want.filter((k) => c.books[k]), ...news]);
      return json(r, { group: 'g1', rev: c.rev, more: false, books: Object.fromEntries([...out].map((k) => [k, { ...c.books[k], marks: Object.values(c.books[k].marks), notes: Object.values(c.books[k].notes) }])) });
    }
    if (path === '/api/limit' && f.shelf) {
      f.shelf.limit = q.postDataJSON().gb * 1e9;
      return json(r, { ok: true });
    }
    if (path === '/api/view' && f.shelf) {
      f.shelf.view = q.postDataJSON();
      return json(r, { ok: true });
    }
    if (path === '/api/private' && f.shelf) return json(r, { books: Object.entries(f.shelf.books).filter(([, b]) => b.private).map(([id, b]) => ({ id, size: 1e9, added: 1766600000, by: person(b.from!)?.name ?? 'Este' })) });
    if (path === '/api/family/sure' && f.home) {
      const { device, yes } = q.postDataJSON();
      f.home.unsure = f.home.unsure.filter((d) => d !== device);
      if (!yes) delete f.home.who[device];
      f.home.rev++;
      return json(r, { ok: true });
    }
    if (path === '/api/use' && f.home) {
      Object.assign(f.home, { ...q.postDataJSON(), chosen: true, rev: f.home.rev + 1 });
      return json(r, { ok: true });
    }
    if (path.startsWith('/api/family') && f.home) {
      const h = f.home;
      const id = path.split('/')[3];
      const of = (p: string) => Object.keys(h.who).filter((d) => h.who[d] === p);
      const seen = (p: Home['people'][number]) => ({ ...p, admin: h.admins.includes(p.id), devices: of(p.id).length, shows: ['reading', 'books'].filter((k) => of(p.id).some((d) => h.shown[d]?.[k])) });
      if (q.method() === 'GET') {
        if (!id) return json(r, { people: h.people.map(seen), me: h.who[me] ?? null, rev: h.rev, asks: h.unsure.filter((d) => d !== me && (h.owner || (h.who[d] === h.who[me] && sure(me)))).map((d) => ({ device: d, name: 'iPad', person: h.who[d] })) });
        if (!h.people.some((p) => p.id === id)) return json(r, { detail: 'no' }, 404);
        const all = Object.assign({}, ...of(id).map((d) => h.shown[d] ?? {}));
        const notes = Object.entries(f.shelf?.books ?? {}).flatMap(([book, b]) => of(id).flatMap((d) => (b.notes?.[d]?.notes.length && !b.private ? [{ book, title: b.card.title, notes: b.notes[d].notes }] : [])));
        const apart = ((all.books ?? []) as { title: string; notes?: object[] }[]).flatMap((b) => (b.notes ? [{ title: b.title, notes: b.notes }] : []));
        return json(r, { ...seen(h.people.find((p) => p.id === id)!), ...all, notes: [...notes, ...apart] });
      }
      h.rev++;
      const b = q.postDataJSON();
      if (q.method() === 'DELETE') {
        h.people.splice(h.people.findIndex((p) => p.id === id), 1);
        for (const d of of(id)) delete h.who[d];
        return json(r, { ok: true });
      }
      if (id === 'me') {
        if (of(b.id).some((d) => d !== me)) h.unsure.push(me);
        h.who[me] = b.id;
      }
      else if (id === 'show') h.shown[me] = b;
      else if (id && typeof b.admin === 'boolean') h.admins = b.admin ? [...h.admins, id] : h.admins.filter((x) => x !== id);
      else if (id) Object.assign(h.people.find((p) => p.id === id)!, b);
      else {
        const p = { id: `p${h.people.length + 1}`, name: b.name, color: b.color ?? 0 };
        h.people.push(p);
        if (b.me) h.who[me] = p.id;
        return json(r, seen(p));
      }
      return json(r, { ok: true });
    }
    if (path === '/api/library' && f.shelf) {
      if (q.method() === 'POST') {
        if (!upload().may) return json(r, { detail: 'El administrador elige quién sube.' }, 409);
        if (upload().left === 0) return json(r, { detail: 'Mañana se podrá subir más.' }, 507);
        const b = q.postDataJSON() as { card: Record<string, unknown>; chapters: { blocks: { text: string }[] }[]; parts: string[]; private?: boolean };
        const text = b.chapters.map((c) => c.blocks.map((x) => x.text).join('')).join('');
        const twin = createHash('sha256').update(text).digest('hex').slice(0, 32);
        const id = b.private ? (Object.entries(f.shelf.books).find(([, x]) => x.twin === twin && yours(x.from))?.[0] ?? randomUUID()) : twin;
        if (!f.shelf.books[id] && Object.keys(f.shelf.books).length * 1e9 >= (f.shelf.limit ?? 100e9)) return json(r, { detail: 'Los libros han llegado al límite.' }, 507);
        let chars = 0;
        const chapterOffsets = b.chapters.map((c) => [chars, (chars += c.blocks.reduce((n, x) => n + x.text.length, 0))][0]);
        f.shelf.books[id] ??= { ...b, card: { ...b.card, chapterOffsets, chars, by: 'Este', added: Object.keys(f.shelf.books).length + 1, size: 1 }, files: {}, from: me, private: b.private, twin: b.private ? twin : undefined };
        f.shelf.rev++;
        (f.shelf.today ??= {})[person(me)?.id ?? ''] = count() + 1;
        return json(r, { id, missing: b.parts.filter((p) => !f.shelf!.books[id].files[p]), left: upload().left });
      }
      const books = seen().filter(([, b]) => b.parts.every((p) => b.files[p]));
      return json(r, { rev: f.shelf.rev, books: books.map(([id, b]) => ({ ...b.card, id, mine: yours(b.from), private: b.private, twin: b.twin, cover: !!b.files.cover, original: !!b.files.original })) });
    }
    if (path.startsWith('/api/library/') && f.shelf) {
      const [, , , id, part] = path.split('/');
      const b = f.shelf.books[id];
      if (!b || (b.private && !yours(b.from) && !(f.home?.owner && q.method() === 'DELETE'))) return json(r, { detail: 'no' }, 404);
      if (q.method() === 'POST' && !part) {
        const hide = q.postDataJSON().private as boolean;
        const name = hide ? randomUUID() : b.twin!;
        delete f.shelf.books[id];
        f.shelf.books[name] = { ...b, private: hide, twin: hide ? id : undefined };
        f.shelf.rev++;
        return json(r, { id: name });
      }
      if (part === 'notes') {
        b.notes ??= {};
        if (q.method() === 'POST') b.notes[me] = q.postDataJSON();
        return json(r, { notes: Object.entries(b.notes).filter(([d]) => d !== me).flatMap(([d, w]) => w.notes.map((n) => ({ ...n, by: person(d)?.name ?? w.name, who: person(d)?.id }))) });
      }
      if (part === 'feet') {
        if (!yours(b.from)) return json(r, { detail: 'no' }, 409);
        b.chapters = q.postDataJSON().chapters;
        return json(r, { ok: true });
      }
      if (q.method() === 'DELETE' && !yours(b.from) && !f.home?.owner) return json(r, { detail: 'Solo quien lo subió.' }, 409);
      if (q.method() === 'DELETE') delete f.shelf.books[id];
      if (q.method() === 'POST') b.files[part] = q.postDataBuffer()!;
      if (q.method() !== 'GET') return f.shelf.rev++, json(r, { ok: true });
      if (part === 'text') return json(r, { chapters: b.chapters });
      return r.fulfill({ headers: cors, contentType: part === 'cover' ? 'image/png' : 'application/pdf', body: b.files[part] });
    }
    if (path === '/api/speech') {
      if (f.delay) await new Promise((x) => setTimeout(x, f.delay));
      if (f.mute && q.postDataJSON().text.includes(f.mute)) return json(r, { detail: 'no' }, 500);
      if (f.fail > 0) {
        f.fail--;
        return json(r, { detail: 'roto' }, 500);
      }
      f.spoken.push(q.postDataJSON());
      return r.fulfill({ headers: cors, contentType: f.sound ? 'audio/mpeg' : 'audio/wav', body: f.sound ?? wav(f.seconds + (q.postDataJSON().pause ?? 0)) }).catch(() => {});
    }
    return json(r, { detail: 'Not found' }, 404);
  });
  return f;
}

/** Leaves the app linked to the fake server before it starts. */
/** Until the page comes to rest. */
const still = (page: Page) => page.evaluate(async () => {
  let last = performance.now();
  const moved = () => (last = performance.now());
  addEventListener('scroll', moved, true);
  while (performance.now() - last < 250) await new Promise((r) => setTimeout(r, 50));
  removeEventListener('scroll', moved, true);
});
/** Taps a sentence. The page may still be gliding, and Safari takes a moment to know where each thing is after that. */
export async function tap(page: Page, n: number) {
  const one = page.locator('.s').nth(n);
  await still(page);
  await one.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await still(page);
  await one.click();
}
export async function linked(page: Page) {
  await page.addInitScript((url) => {
    const s = JSON.parse(localStorage.getItem('aedo.settings') ?? '{}');
    if (!s.servers)
      localStorage.setItem('aedo.settings', JSON.stringify({ ...s, onboarded: true, activeServer: 'srv1', servers: [{ id: 'srv1', name: 'Torre', kind: 'aedo', url, token: 'tok', addedAt: 1 }] }));
  }, SERVER);
}
