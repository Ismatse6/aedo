/**
 * What is said aloud by someone within a paragraph, and what is told. It only looks at the marks of a Spanish book:
 * the dash and the quotation marks. Who says it is another matter, and is found out by the server.
 */
export interface Piece {
  from: number;
  to: number;
  /** The turn within the paragraph: two pieces with the narrator in between are of the same person. None: the narrator. */
  turn?: number;
}

const DASH = /[—―]|(?<=^|\s)[–-](?=[\p{L}¿¡«“"…])|(?<=[\p{L}\d.,;:!?…»”])–(?=[\s.,;:!?…]|$)/gu;
const ENDS = /[.!?…:][»”"’)]*\s*$/u;
const STARTS = /^\s*[¿¡«“"(…]*\p{Lu}|^\s*[¿¡]/u;
/** After these words comes a speech in quotation marks, and not a title or a word that stands out. */
const QUOTES: [string, string][] = [['«', '»'], ['“', '”'], ['"', '"']];

function byDash(text: string, marks: number[]): Piece[] {
  const out: Piece[] = [];
  let turn = -1;
  let from = 0;
  let speech = false;
  const put = (to: number) => {
    if (to > from) out.push(speech ? { from, to, turn } : { from, to });
    from = to;
  };
  // In narration, a dash that does not open a speech opens a remark, and the next one closes it.
  let remark = false;
  marks.forEach((at, i) => {
    const before = text.slice(0, at);
    const after = text.slice(at + 1);
    // Older books leave no space: «—¿Vienes?—No.».
    const opens = !after.startsWith(' ') && (/\s$/.test(before) || !before || (ENDS.test(before) && STARTS.test(after)));
    if (!speech) {
      const first = turn < 0;
      if (remark) return void (remark = false);
      if (first && at > 0 && !/^\s*$/.test(before) && !(ENDS.test(before) && STARTS.test(after))) return void (remark = opens);
      // Back to whoever was speaking. The punctuation after the dash is of the narrator.
      const skip = first ? 0 : (/^[.,;:…!?]+/.exec(after)?.[0].length ?? 0);
      // «—¿Vienes? —preguntó Ana. —No.»: what was told has ended, and this dash opens. Someone else may be answering.
      const another = !first && /\s$/.test(before) && opens && ENDS.test(before) && STARTS.test(after);
      put(first || another ? at : at + 1 + skip);
      if (!text.slice(from).trim()) return;
      speech = true;
      if (first || another) turn++;
      return;
    }
    const next = marks[i + 1];
    const closed = next !== undefined && !/\s/.test(text[next - 1]) && !/^\s*[\p{L}¿¡]/u.test(text.slice(next + 1, next + 2));
    put(at);
    // «—¿Vienes? —No.» on the same line are two people. «—No. —Se levantó—. Vamos.» is one.
    if (opens && ENDS.test(before) && STARTS.test(after) && !closed) turn++;
    else speech = false;
  });
  put(text.length);
  return out;
}

/** The verbs with which someone is said to speak, by how they begin. */
const SAYS = '(?:dij|dic|dec|pregunt|respond|contest|replic|repus|exclam|grit|murmur|susurr|añad|repit|repet|insist|orden|pid|ped|suplic|explic|coment|observ|adv[ie]rt|interrump|mascull|balbuc|solloz|r[ou]e?g|afirm|asegur|n[ie]+g|continu|pros[ei]gu|concluy|inquir|agreg|apunt|señal|protest|suspir|anunci|prop[ou]n|admit|reconoc|conf[ie]+s|bram|terci|objet|record|p[ie]+ns)';
const PRONOUN = '(?:(?:me|te|se|le|les|nos|lo|la) ){0,2}';
/** «dijo Ana», «se preguntó», «responde ella», and neither «la de antes» nor a name: what the narrator says in the middle of a quotation. */
const REMARK = new RegExp(`\\s*[—–]\\s?${PRONOUN}(?:${SAYS}\\p{Ll}*|\\p{Ll}+(?:ó|ía|aba|jo|uso|izo|aron|ieron))(?=[\\s,.:;—–])[^—–]*(?:[—–][.,;:…!?]*|(?=[»”"]$))`, 'gu');
/** What comes after a quotation says who has spoken: «Sí», respondió Ana. */
const TOLD = new RegExp(`^\\s*[,.]?\\s*[—–]?\\s*${PRONOUN}${SAYS}\\p{Ll}*(?![\\p{L}])`, 'u');

/** A quotation, without the remarks in it. */
function quoted(text: string, from: number, to: number, turn: number): Piece[] {
  const out: Piece[] = [];
  let at = from;
  for (const m of text.slice(from, to).matchAll(REMARK)) {
    const [a, b] = [from + m.index!, from + m.index! + m[0].length];
    if (a === from) continue;
    out.push({ from: at, to: a, turn }, { from: a, to: b });
    at = b;
  }
  if (at < to) out.push({ from: at, to, turn });
  return out;
}

function byQuotes(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  let turn = -1;
  let last = 0;
  while (at < text.length) {
    const next = QUOTES.map(([a, b]) => ({ a, b, i: text.indexOf(a, at) })).filter((x) => x.i >= 0).sort((x, y) => x.i - y.i)[0];
    if (!next) break;
    let end = text.indexOf(next.b, next.i + 1);
    if (end < 0) end = text.length - 1;
    const inside = text.slice(next.i + 1, end);
    const before = text.slice(0, next.i);
    // Titles, nicknames and words in another sense: they have no verb of speech, no pause and are short.
    const after = text.slice(end + 1);
    const colon = /:\s*$/.test(before);
    const said = STARTS.test(inside) && (/[.,!?…;:]\s*$/.test(inside) || /^\s*[,.]?\s*\p{Ll}/u.test(after) || /^[.;:!?…]/.test(after) || colon || !before.trim()) && (/[:,.!?…]\s*$/.test(before) || !before.trim()) && (colon || inside.trim().split(/\s+/).length > 1);
    // «Ven aquí», dijo Ana, «que es tarde».
    const goesOn = turn >= 0 && /,\s*$/.test(before) && TOLD.test(text.slice(last, next.i));
    if (said || goesOn || (STARTS.test(inside) && TOLD.test(after) && (!before.trim() || /[:,.!?…]\s*$/.test(before))) || (!before.trim() && /[!?.…,]\s*$/.test(inside))) {
      if (next.i > last) out.push({ from: last, to: next.i });
      // After a full stop or a colon it may be someone else. If it is not, nothing is lost by asking twice.
      if (turn < 0 || /[.!?…:]\s*$/.test(text.slice(last, next.i))) turn++;
      out.push(...quoted(text, next.i, end + 1, turn));
      last = end + 1;
    }
    at = end + 1;
  }
  if (last < text.length) out.push({ from: last, to: text.length });
  return out;
}

/** The pieces of a paragraph, in order and without leaving anything out. */
export function pieces(text: string): Piece[] {
  const marks = [...text.matchAll(DASH)].map((m) => m.index!);
  if (marks.length) {
    const out = byDash(text, marks);
    if (out.some((p) => p.turn !== undefined)) return out;
  }
  // A long speech goes on in the next paragraph, which begins by closing the quotation marks.
  if (/^\s*»/.test(text)) return [{ from: 0, to: text.length, turn: 0 }];
  if (/[«“"]/.test(text)) return byQuotes(text);
  return [{ from: 0, to: text.length }];
}
