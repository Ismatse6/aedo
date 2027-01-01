import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { AudioSample, AudioSampleSource, Mp4OutputFormat, NullTarget, Output } from 'mediabunny';
import { getClip } from './db';
import { frames, type Mark } from './mp3';
import { closing, opening, type Audiobook, type Bytes } from './mp4';

/**
 * An audiobook that Apple Books and the like take as such. They want AAC, and not every browser can make it, so the same
 * encoder goes with the app for all of them. It is big, and only comes when someone asks for one of these.
 *
 * It is slow as well, so the book is cut and several pieces are made at once. AAC goes in packets of a fixed length, each
 * of which needs the one before to be heard. A piece starts a little before its place and ends a little after it, on the
 * same grid as the rest, and what it has of the others is thrown away: what is left sounds as if it had been made in one go.
 */

/** For one voice, it sounds as what it comes from. */
const BITS = 64000;
const FRAME = 1024;
/** In packets: the most that each piece has of its own, and what it shares at each end. */
const PIECE = 3000;
const LEAD = 4;
/** In packets: what is handed to the encoder each time. It only waits, or stops, between one and the next. */
const FEED = 64;
/** In packets: where the best place to cut is looked for. There is a pause between two sentences. */
const LOOK = 500;
const AHEAD = 4;
/** Of a book, how many clips may turn out to be damaged: the rest is still worth having. */
const DAMAGED = 3;
/** Too many of the clips are damaged: they have to be downloaded again. */
export class BadClips extends Error {
  name = 'BadClips';
}
/** How many at once: all but one of the processors, so that the page still answers, and never so many that the memory of a phone suffers. */
const LANES = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));

interface Piece { packets: Bytes[]; config: Bytes; delay: number }

/** The quietest place near the end of what is going to be a piece, in packets. */
function pause(pcm: Float32Array): number {
  let best = Infinity;
  let at = 0;
  const power = (i: number) => {
    let n = 0;
    for (let k = i * FRAME; k < (i + 1) * FRAME; k++) n += pcm[k] * pcm[k];
    return n;
  };
  const end = pcm.length / FRAME - LEAD;
  const all = Array.from({ length: LOOK + 2 }, (_, i) => power(end - LOOK + i - 1));
  for (let i = 1; i <= LOOK; i++) {
    const n = all[i - 1] + all[i] + all[i + 1];
    if (n <= best) [best, at] = [n, end - LOOK + i - 1];
  }
  return at;
}

async function encode(pcm: Float32Array, rate: number, signal: AbortSignal): Promise<Piece> {
  const packets: Bytes[] = [];
  let config: Bytes | undefined;
  let delay = 0;
  let frame = 0;
  const source = new AudioSampleSource({
    codec: 'aac', bitrate: BITS,
    onEncodedPacket: (p, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !config) {
        config = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : new Uint8Array(d).slice();
        frame = Math.round(p.duration * rate);
        delay = Math.max(0, Math.round(-p.timestamp * rate));
      }
      packets.push(p.data as Bytes);
    },
  });
  // It is only used to lead the encoder: the file is put together here, with its chapters.
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new NullTarget() });
  output.addAudioTrack(source);
  const stop = () => output.cancel().catch(() => {});
  signal.addEventListener('abort', stop);
  try {
    signal.throwIfAborted();
    await output.start();
    for (let at = 0; at < pcm.length; at += FEED * FRAME) {
      signal.throwIfAborted();
      const s = new AudioSample({ data: pcm.subarray(at, at + FEED * FRAME), format: 'f32', numberOfChannels: 1, sampleRate: rate, timestamp: at / rate });
      try {
        await source.add(s);
      } finally {
        s.close();
      }
    }
    await output.finalize();
    signal.throwIfAborted();
  } catch (e) {
    await stop();
    throw e;
  } finally {
    signal.removeEventListener('abort', stop);
  }
  if (!config || frame !== FRAME || delay % FRAME) throw new Error('aac');
  return { packets, config, delay };
}

export async function m4b(about: Pick<Audiobook, 'title' | 'artist' | 'note' | 'cover'>, clips: { key: string; chapter: number; title: string }[], outside: AbortSignal, step: (share: number) => void): Promise<{ file: Blob; damaged: number }> {
  registerAacEncoder();
  // If one piece fails, the others are not needed.
  const control = new AbortController();
  const { signal } = control;
  const stop = () => control.abort(outside.reason);
  outside.addEventListener('abort', stop);
  if (outside.aborted) stop();

  const parts: Blob[] = [];
  const sizes: number[] = [];
  let config: Bytes | undefined;
  let delay = 0;
  /** What is being made, in order. `until`: the packet where the next one goes on, without counting the ones that the encoder adds. */
  const making: { job: Promise<Piece>; until?: number }[] = [];
  let first = true;
  const collect = async () => {
    const { job, until } = making.shift()!;
    const p = await job;
    if (first) ({ config, delay } = p);
    const before = p.delay / FRAME;
    if (until && p.packets.length < before + until) throw new Error('aac');
    const mine = p.packets.slice(first ? 0 : before + LEAD, until && before + until);
    first = false;
    for (const x of mine) sizes.push(x.length);
    // The browser may take to the disk what is already in a Blob.
    parts.push(new Blob(mine));
  };
  const start = async (pcm: Float32Array, until?: number) => {
    if (making.length >= LANES) await collect();
    const job = encode(pcm, rate, signal);
    // It may fail long before its turn comes.
    job.catch(() => {});
    making.push({ job, until });
  };

  let rate = 0;
  let ctx: OfflineAudioContext | undefined;
  let damaged = 0;
  const sound = async (key: string): Promise<Float32Array | undefined> => {
    const c = await getClip(key);
    if (!c) return;
    if (!ctx) {
      rate = frames(new Uint8Array(c.data)).rate || 24000;
      ctx = new OfflineAudioContext(1, 1, rate);
    }
    const a = await ctx.decodeAudioData(c.data.slice(0)).catch((e) => console.error(e));
    if (!a) {
      if (++damaged > DAMAGED) throw new BadClips();
      return;
    }
    const one = a.getChannelData(0);
    if (a.numberOfChannels > 1) {
      const two = a.getChannelData(1);
      for (let i = 0; i < one.length; i++) one[i] = (one[i] + two[i]) / 2;
    }
    return one;
  };

  const marks: Mark[] = [];
  let samples = 0;
  /** The piece that is being filled. */
  let pcm = new Float32Array((PIECE + LEAD) * FRAME);
  let used = 0;
  const pour = async (one: Float32Array) => {
    for (let at = 0; at < one.length; ) {
      const some = one.subarray(at, at + pcm.length - used);
      pcm.set(some, used);
      used += some.length;
      at += some.length;
      if (used < pcm.length) continue;
      const done = pcm;
      const until = pause(done);
      const rest = done.subarray((until - LEAD) * FRAME);
      pcm = new Float32Array((LEAD + PIECE + LEAD) * FRAME);
      pcm.set(rest);
      used = rest.length;
      await start(done.slice(0, (until + LEAD) * FRAME), until);
    }
  };
  try {
    let last = -1;
    // The first one says what the rest are like.
    const begins = clips.length ? await sound(clips[0].key) : undefined;
    for (let i = 0; i < clips.length; i += AHEAD) {
      signal.throwIfAborted();
      const some = clips.slice(i, i + AHEAD);
      for (const [k, one] of (await Promise.all(some.map((c, k) => (i + k === 0 ? begins : sound(c.key))))).entries()) {
        if (!one) continue;
        if (some[k].chapter !== last) marks.push({ title: some[k].title, start: samples / rate, end: 0 });
        last = some[k].chapter;
        samples += one.length;
        marks[marks.length - 1].end = samples / rate;
        await pour(one);
      }
      step(i / clips.length);
    }
    if (!samples) throw new BadClips();
    await start(pcm.slice(0, used));
    while (making.length) await collect();
    signal.throwIfAborted();
  } catch (e) {
    control.abort();
    // Nothing of this one is left working, or taking memory, when someone asks for the next.
    await Promise.allSettled(making.map((x) => x.job));
    throw e;
  } finally {
    outside.removeEventListener('abort', stop);
  }
  const { inside, after } = closing({ ...about, marks, rate, config: config!, sizes, frame: FRAME, delay });
  const bytes = sizes.reduce((n, x) => n + x, 0) + inside.length;
  return { file: new Blob([opening(bytes), ...parts, inside, after], { type: 'audio/mp4' }), damaged };
}
