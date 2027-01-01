import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * Every request to a voice server is signed with the key of this device, so the key itself never travels: neither the
 * home wifi nor another computer found at the same address can copy it. `keys.py` checks it on the other side.
 * The browser only has its own cryptography in secure pages, and the ones a home server gives are not.
 */
const text = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));
const mac = (digest: string, s: string) => bytesToHex(hmac(sha256, utf8ToBytes(digest), utf8ToBytes(s)));

const digests = new Map<string, string>();
const digestOf = (token: string) => {
  let d = digests.get(token);
  if (!d) digests.set(token, (d = text(token)));
  return d;
};

/** How far the clock of each server is from this one, in seconds. */
const clocks = new Map<string, number>();
export const setClock = (token: string, theirs: number) => void clocks.set(token, theirs - Date.now() / 1000);
/** It says its time with what it answers, between `from` and `to`. What the way takes is not a difference between clocks. */
export function tune(token: string, theirs: number, from: number, to: number) {
  const off = theirs - (from + to) / 2000;
  if (Math.abs(off - (clocks.get(token) ?? 0)) > Math.max(1.5, (to - from) / 2000)) clocks.set(token, off);
}
/** The same, in milliseconds. Zero while it is not worth it. */
export const skew = (token: string) => (clocks.get(token) ?? 0) * 1000;

export interface Signed {
  header: string;
  /** What only this server can answer. */
  proof: string;
}

export function sign(token: string, method: string, path: string, nonce = bytesToHex(randomBytes(16)), at = Math.round(Date.now() / 1000 + (clocks.get(token) ?? 0))): Signed {
  const digest = digestOf(token);
  const [name, query = ''] = path.split('?', 2);
  const signature = mac(digest, [method, decodeURIComponent(name), query, at, nonce].join('\n'));
  return { header: `Aedo ${text(`aedo:${digest}`).slice(0, 16)}.${at}.${nonce}.${signature}`, proof: mac(digest, `yes\n${signature}`) };
}
