// Playing a few seconds of a fragmented episode without downloading it.
//
// This is the payoff of the 0.29.0 format change, and the reason MSE was the
// right client strategy: with Media Source Extensions, JS owns every network
// request, so it can attach a Drive bearer or a daemon token — the thing an
// <audio> element fundamentally cannot do. One mechanism therefore works on
// desktop AND web, where the alternatives (a service worker; a Tauri custom
// protocol handler) each only work on one.
//
// Three range requests per episode, then one per clip:
//
//   head  first 4 KB   -> init segment + timescale + total size
//   tail  last 64 KB   -> the mfra random-access index
//   clip  ~64 KB       -> the fragments covering [startMs, endMs]
//
// Head and tail are cached per episode, so the second clip from an episode
// costs one request of ~64 KB against the 3 MB the old path required.

import {
  clipByteRange,
  initSegmentEnd,
  mediaTimescale,
  mfraSizeFromTail,
  parseMfra,
  type FragmentIndex,
} from "./mp4Index";

/** AAC-LC in MP4 — what `condense` writes. Verified supported in WKWebView
 *  (Tauri) and in browsers; `isSupported()` still checks at runtime because
 *  being wrong here is silent. */
export const CLIP_MIME = 'audio/mp4; codecs="mp4a.40.2"';

/** How much of the tail to pull looking for `mfra`. It grows ~19 bytes per
 *  fragment, so 64 KB covers roughly a 90-minute episode. */
const TAIL_BYTES = 64 * 1024;
/** Enough for any init segment we produce (~709 bytes) with room to spare. */
const HEAD_BYTES = 4 * 1024;

/**
 * Fetch `bytes=start-end` (inclusive), returning the bytes and the file's
 * total size. Callers supply this so the same code serves the daemon (token in
 * the URL) and Drive (bearer header) — the whole point of owning the fetch.
 */
export type RangeFetcher = (
  start: number,
  end: number,
) => Promise<{ bytes: Uint8Array; totalSize: number }>;

export interface EpisodeAudioMeta {
  init: Uint8Array;
  index: FragmentIndex;
  totalSize: number;
  /** Where media data STOPS — the `mfra` offset, not the end of the file.
   *  The index is not audio, and a clip in the final fragment would otherwise
   *  append the table of contents to the SourceBuffer. */
  mediaEnd: number;
}

/** Is clip playback usable in this runtime at all? */
export function isSupported(): boolean {
  return (
    typeof MediaSource !== "undefined" &&
    typeof MediaSource.isTypeSupported === "function" &&
    MediaSource.isTypeSupported(CLIP_MIME)
  );
}

/**
 * Read an episode's init segment and fragment index.
 *
 * Returns `null` when the file is not fragmented — an un-migrated Drive file,
 * say — which is how the caller knows to fall back rather than fetch garbage.
 */
export async function readEpisodeAudioMeta(fetchRange: RangeFetcher): Promise<EpisodeAudioMeta | null> {
  const head = await fetchRange(0, HEAD_BYTES - 1);
  const initEnd = initSegmentEnd(head.bytes);
  if (initEnd === null) return null; // plain MP4: this path does not apply
  const timescale = mediaTimescale(head.bytes.subarray(0, initEnd));
  if (timescale === null) return null;

  const total = head.totalSize;
  const tailStart = Math.max(initEnd, total - TAIL_BYTES);
  const tail = await fetchRange(tailStart, total - 1);
  const index = parseMfra(tail.bytes, tailStart, timescale);
  if (!index) return null; // no random-access index; cannot seek cheaply

  const mfraSize = mfraSizeFromTail(tail.bytes);
  return {
    init: head.bytes.subarray(0, initEnd),
    index,
    totalSize: total,
    mediaEnd: mfraSize === null ? total : total - mfraSize,
  };
}

/** Per-episode head+index cache. A review session replays lines from a handful
 *  of episodes; without this each clip would re-pay both round trips. */
export class EpisodeAudioCache {
  private readonly pending = new Map<string, Promise<EpisodeAudioMeta | null>>();

  get(key: string, fetchRange: RangeFetcher): Promise<EpisodeAudioMeta | null> {
    const hit = this.pending.get(key);
    if (hit) return hit;
    // Failures are cached too: a deleted or unfragmented episode must not be
    // re-probed once per card.
    const task = readEpisodeAudioMeta(fetchRange).catch(() => null);
    this.pending.set(key, task);
    return task;
  }
}

export interface ClipBytes {
  /** init + the covering fragments, ready to append to a SourceBuffer. */
  init: Uint8Array;
  fragments: Uint8Array;
  /** Where the first fetched fragment begins, in ms. `startMs` lands at or
   *  after this — the decoder needs the run-up. */
  fragmentStartMs: number;
}

/** Fetch exactly the fragments covering `[startMs, endMs)`. */
export async function fetchClip(
  meta: EpisodeAudioMeta,
  fetchRange: RangeFetcher,
  startMs: number,
  endMs: number,
): Promise<ClipBytes | null> {
  const range = clipByteRange(meta.index, meta.mediaEnd, startMs, endMs);
  if (!range) return null;
  const { bytes } = await fetchRange(range.start, range.end - 1);
  return { init: meta.init, fragments: bytes, fragmentStartMs: range.fragmentStartMs };
}

function onceEvent(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => target.addEventListener(name, () => resolve(), { once: true }));
}

async function appendChunk(sb: SourceBuffer, chunk: Uint8Array): Promise<void> {
  sb.appendBuffer(chunk as unknown as BufferSource);
  await onceEvent(sb, "updateend");
}

/** A prepared, playing clip. `stop()` is idempotent. */
export interface PlayingClip {
  stop(): void;
}

/**
 * Play `[startMs, endMs)` of an episode through MediaSource.
 *
 * The fetched range starts at a fragment boundary at or before `startMs`, so
 * playback seeks forward to the exact moment after appending — appending is
 * about giving the decoder enough to work with, seeking is about what the
 * learner hears.
 */
export async function playClip(
  clip: ClipBytes,
  startMs: number,
  endMs: number,
  audio: HTMLAudioElement = new Audio(),
): Promise<PlayingClip> {
  const media = new MediaSource();
  const url = URL.createObjectURL(media);
  audio.src = url;

  let stopped = false;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    audio.pause();
    URL.revokeObjectURL(url);
  };

  await onceEvent(media, "sourceopen");
  const sb = media.addSourceBuffer(CLIP_MIME);

  // SHIFT THE CLIP TO TIME ZERO.
  //
  // A fragment from 91 seconds into an episode carries presentation timestamps
  // of ~91 s. Appended as-is, the buffer holds two seconds of audio preceded by
  // a 91-second void, and WebKit — far stricter about leading gaps than
  // Chromium — tries to play the hole: the result stutters and breaks up badly
  // enough to be unintelligible, which is exactly what the founder heard.
  //
  // `timestampOffset` rebases the appended media so the fetched fragment starts
  // at 0 and the buffer is contiguous from the first sample. Every time below
  // is therefore relative to the fragment, not the episode.
  sb.timestampOffset = -clip.fragmentStartMs / 1000;

  await appendChunk(sb, clip.init);
  await appendChunk(sb, clip.fragments);
  if (media.readyState === "open") media.endOfStream();

  // Relative to the rebased timeline. The fetched fragment begins at or before
  // the line, so this is >= 0 and usually a fraction of a second.
  audio.currentTime = Math.max(0, (startMs - clip.fragmentStartMs) / 1000);
  // Stop at the end of the LINE, not the end of the fetched fragments — the
  // range deliberately overshoots on both sides.
  const endSec = (endMs - clip.fragmentStartMs) / 1000;
  const onTime = () => {
    if (audio.currentTime >= endSec) {
      audio.removeEventListener("timeupdate", onTime);
      cleanup();
    }
  };
  audio.addEventListener("timeupdate", onTime);
  audio.addEventListener("ended", cleanup, { once: true });
  await audio.play();
  return { stop: cleanup };
}
