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
  sidxDuration,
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
  /** Cancels the request (the streaming player abandons a chunk on a seek). */
  signal?: AbortSignal,
) => Promise<{ bytes: Uint8Array; totalSize: number }>;

export interface EpisodeAudioMeta {
  init: Uint8Array;
  index: FragmentIndex;
  totalSize: number;
  /** Where media data STOPS — the `mfra` offset, not the end of the file.
   *  The index is not audio, and a clip in the final fragment would otherwise
   *  append the table of contents to the SourceBuffer. */
  mediaEnd: number;
  /** The length the file's up-front `sidx` declares (0.76.6+), or null. */
  sidx?: { ticks: number; timescale: number } | null;
}

/** Is clip playback usable in this runtime at all? */
function sourceConstructor(): typeof MediaSource | undefined {
  return (
    globalThis.MediaSource ??
    (globalThis as unknown as { ManagedMediaSource?: typeof MediaSource })
      .ManagedMediaSource
  );
}
export function isSupported(): boolean {
  const ctor = sourceConstructor();
  return (
    !!ctor &&
    typeof ctor.isTypeSupported === "function" &&
    ctor.isTypeSupported(CLIP_MIME)
  );
}

/**
 * Read an episode's init segment and fragment index.
 *
 * Returns `null` when the file is not fragmented — an un-migrated Drive file,
 * say — which is how the caller knows to fall back rather than fetch garbage.
 */
export async function readEpisodeAudioMeta(
  fetchRange: RangeFetcher,
): Promise<EpisodeAudioMeta | null> {
  const head = await fetchRange(0, HEAD_BYTES - 1);
  const initEnd = initSegmentEnd(head.bytes);
  if (initEnd === null) return null; // plain MP4: this path does not apply
  const timescale = mediaTimescale(head.bytes.subarray(0, initEnd));
  if (timescale === null) return null;

  const total = head.totalSize;
  let tailStart = Math.max(initEnd, total - TAIL_BYTES);
  let tail = await fetchRange(tailStart, total - 1);
  const mfraSize = mfraSizeFromTail(tail.bytes);
  if (
    mfraSize !== null &&
    mfraSize > tail.bytes.byteLength &&
    total - mfraSize >= initEnd
  ) {
    // A long episode's index outgrows the tail read: fetch it at its size.
    tailStart = total - mfraSize;
    tail = await fetchRange(tailStart, total - 1);
  }
  const index = parseMfra(tail.bytes, tailStart, timescale);
  if (!index) return null; // no random-access index; cannot seek cheaply

  return {
    init: head.bytes.subarray(0, initEnd),
    index,
    totalSize: total,
    mediaEnd: mfraSize === null ? total : total - mfraSize,
    sidx: sidxDuration(head.bytes),
  };
}

/** A probe's outcome: the metadata, or why there is none. `meta: null` with no
 *  `error` means the file genuinely carries no fragment index. */
export interface EpisodeAudioProbe {
  meta: EpisodeAudioMeta | null;
  /** Set only when the probe THREW — a fetch failure, not a fact about the
   *  file. Carried so the caller can say which happened. */
  error?: unknown;
}

/** Per-episode head+index cache. A review session replays lines from a handful
 *  of episodes; without this each clip would re-pay both round trips. */
export class EpisodeAudioCache {
  private readonly pending = new Map<string, Promise<EpisodeAudioProbe>>();

  get(key: string, fetchRange: RangeFetcher): Promise<EpisodeAudioProbe> {
    const hit = this.pending.get(key);
    if (hit) return hit;

    // Two very different "no meta" cases, which an earlier `.catch(() => null)`
    // flattened into one — and caching both meant a single bad moment made an
    // episode silent for the whole session:
    //
    //   null  — the file is not fragmented, or carries no index. A permanent
    //           property of those bytes. Cache it; re-probing once per card
    //           would cost two round trips each to learn the same thing.
    //   throw — the fetch failed: the episode was still being condensed, the
    //           daemon was busy, a Drive token had just expired. Nothing about
    //           the episode, everything about the moment. Caching it stranded
    //           the reviewer on synthetic speech for an episode that played
    //           perfectly in the library a minute later.
    //
    // So evict on throw and let the next card retry. The promise itself still
    // resolves rather than rejecting — callers (including the fire-and-forget
    // prewarm) want meta-or-nothing, and concurrent callers share this one
    // in-flight probe, which is what stops a stampede.
    //
    // The thrown REASON is kept, though. Collapsing it to a bare null made the
    // caller report every failure as "not fragmented" — so a CORS-rejected
    // fetch, which is a wiring bug in a completely different file, read as a
    // statement about the audio format and sent two rounds of investigation
    // at the wrong layer. A diagnostic that confidently names the wrong cause
    // is worse than one that says nothing.
    const task = readEpisodeAudioMeta(fetchRange).then(
      (meta) => ({ meta }),
      (error: unknown) => {
        this.pending.delete(key);
        return { meta: null, error };
      },
    );
    this.pending.set(key, task);
    return task;
  }

  /** Forget a probe whose bytes were replaced (see
   *  {@link StaleAudioMetaError}), so the next `get` reads the new file. Only
   *  that probe: one a concurrent caller already re-ran is kept. */
  invalidate(key: string, stale: Promise<EpisodeAudioProbe>): void {
    if (this.pending.get(key) === stale) this.pending.delete(key);
  }
}

/**
 * The file is no longer the one the cached metadata describes: its size
 * changed. The background index migration (0.76.6) rewrites an episode in
 * place — the daemon renames the indexed copy over the same path, the
 * desktop's Drive pass updates the same file id — and inserting the `sidx`
 * shifts every fragment, so the cached index's byte offsets now point into
 * the middle of other boxes, and the clip "decodes to an empty buffer".
 * The insertion always grows the file (as would any re-condense, in
 * practice), and every range response carries the total size, so the
 * mismatch is free to detect on the clip fetch itself.
 */
export class StaleAudioMetaError extends Error {
  constructor() {
    super("episode audio changed since it was indexed");
    this.name = "StaleAudioMetaError";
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
  const { bytes, totalSize } = await fetchRange(range.start, range.end - 1);
  if (totalSize !== meta.totalSize) throw new StaleAudioMetaError();
  return {
    init: meta.init,
    fragments: bytes,
    fragmentStartMs: range.fragmentStartMs,
  };
}

/**
 * A line's clip bytes through the per-episode index cache, re-probing ONCE if
 * the file was replaced since that index was read (an open review session
 * outlives the background index migration). `null`: the file has no index.
 * Throws the probe's own failure, so callers can still tell a failed request
 * from a fact about the file.
 */
export async function loadClip(
  cache: EpisodeAudioCache,
  key: string,
  fetchRange: RangeFetcher,
  startMs: number,
  endMs: number,
): Promise<ClipBytes | null> {
  for (let attempt = 0; ; attempt++) {
    const probing = cache.get(key, fetchRange);
    const probe = await probing;
    if (probe.error) throw probe.error;
    if (!probe.meta) return null;
    try {
      return await fetchClip(probe.meta, fetchRange, startMs, endMs);
    } catch (e) {
      if (!(e instanceof StaleAudioMetaError) || attempt > 0) throw e;
      cache.invalidate(key, probing);
    }
  }
}

/** How many clips' bytes to keep. A card on screen plus the couple just
 *  played — enough that re-pressing `o`, or an Again re-queue coming back
 *  around, is instant, without holding a session's worth of audio (~98 KB
 *  each) in memory. */
const CLIP_CACHE_SIZE = 4;

/**
 * Clip bytes already fetched, keyed by episode + bounds.
 *
 * The index probe is cached per episode, but the CLIP itself was fetched fresh
 * on every press — and on a Drive episode that is the whole cost: ~98 KB over
 * a 9–112 KB/s link, measured at 1.5–1.8 s with the index already warm. The
 * bytes are immutable for a given (episode, start, end), so the only reason
 * to fetch them twice is that nobody kept them.
 *
 * Keeping this separate from `EpisodeAudioCache` because the lifetimes differ:
 * an episode's index is worth holding for the session, a specific clip's bytes
 * only until the learner has moved a few cards past it.
 */
export class ClipBytesCache {
  private readonly entries = new Map<string, Promise<ClipBytes | null>>();

  /** NUL as the separator, deliberately: an episode id is a library-relative
   *  PATH ("GO! Vive a tu manera/S01E03 Episodio 3") and may contain any
   *  printable character a title does, so a visible delimiter could be forged
   *  by a title and collide two different clips onto one key. */
  static key(episodeId: string, startMs: number, endMs: number): string {
    return `${episodeId}\u0000${startMs}\u0000${endMs}`;
  }

  /** Fetch once per (episode, bounds). Concurrent callers — the prefetch and
   *  an impatient keypress — share the one request rather than racing.
   *
   *  A failed load REJECTS, with the load's own error, and is not remembered.
   *  This used to resolve `null`, which `playLineClip` can only read as "clip
   *  not placeable" — so a replaced file (`StaleAudioMetaError`) or a dropped
   *  request reached analytics as `no_index`, a claim about the file that the
   *  file never made. Speculative callers swallow the rejection themselves. */
  get(
    key: string,
    load: () => Promise<ClipBytes | null>,
  ): Promise<ClipBytes | null> {
    const hit = this.entries.get(key);
    if (hit) {
      // Refresh recency: re-inserting moves it to the end of Map order, which
      // is the eviction order below.
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    const task = load();
    // A failed fetch must not be remembered — the next press should try again,
    // exactly as the index probe does. Only THIS entry: a retry that already
    // replaced it stays. (This branch handles the rejection, so a warm-up
    // nobody awaited cannot surface as an unhandled one through it.)
    task.catch(() => {
      if (this.entries.get(key) === task) this.entries.delete(key);
    });
    this.entries.set(key, task);
    while (this.entries.size > CLIP_CACHE_SIZE) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    return task;
  }
}

/** Subscribe before triggering the operation, including synchronous hosts. */
function mediaEvent(
  target: EventTarget,
  event: string,
  start: () => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const clear = () => {
      target.removeEventListener(event, done);
      signal?.removeEventListener("abort", abort);
    };
    const done = () => {
      clear();
      resolve();
    };
    const abort = () => {
      clear();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    target.addEventListener(event, done, { once: true });
    try {
      start();
    } catch (error) {
      clear();
      reject(error);
    }
  });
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
  signal?: AbortSignal,
): Promise<PlayingClip> {
  const ctor = sourceConstructor();
  if (!ctor) throw new Error("Clip playback is unavailable on this device");
  signal?.throwIfAborted();
  audio.disableRemotePlayback = true;
  const media = new ctor();
  const url = URL.createObjectURL(media);

  let stopped = false;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener("abort", cleanup);
    audio.pause();
    // RELEASE the element, don't just pause it.
    //
    // A paused <audio> with a src is still the system's current media target,
    // so after a review session ended, the play/pause key on the keyboard
    // resurrected the last clip — audio from a session the learner had
    // already finished, with no visible source. Detaching the src and
    // reloading drops it out of the media session entirely.
    //
    // Order matters: revoke AFTER load(), or the element briefly reloads a
    // URL that no longer resolves and logs a media error on the way out.
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  };

  signal?.addEventListener("abort", cleanup, { once: true });
  try {
    await mediaEvent(
      media,
      "sourceopen",
      () => {
        audio.src = url;
      },
      signal,
    );
    const sb = media.addSourceBuffer(CLIP_MIME);

    // Rebase fragments on zero so WebKit never plays the leading gap.
    try {
      sb.mode = "sequence";
    } catch {
      // Some implementations refuse; the offset is the fallback expression.
      sb.timestampOffset = -clip.fragmentStartMs / 1000;
    }

    for (const bytes of [clip.init, clip.fragments]) {
      await mediaEvent(
        sb,
        "updateend",
        () => sb.appendBuffer(bytes as unknown as BufferSource),
        signal,
      );
    }
    if (media.readyState === "open") media.endOfStream();

    // An empty buffer here means every frame was dropped. That must be an ERROR
    // and not silent success: the caller can only fall back to speech if it is
    // told something went wrong, and "no sound at all, no fallback" is a worse
    // failure than the stutter this replaced.
    if (sb.buffered.length === 0) {
      cleanup();
      throw new Error("clip decoded to an empty buffer");
    }

    // The exact line can start partway through the first fragment.
    const bufferedEnd = sb.buffered.end(sb.buffered.length - 1);
    const from = Math.min(
      Math.max(0, (startMs - clip.fragmentStartMs) / 1000),
      bufferedEnd,
    );
    audio.currentTime = from;

    // Stop at the end of the LINE, not of the fetched fragments — the range
    // overshoots on both sides deliberately.
    //
    // But NEVER let the stop point land at or before the start. If the seek got
    // clamped, or the arithmetic is off, `timeupdate` fires once and pauses
    // immediately: no sound, no error, and a promise that resolved successfully
    // so the caller has nothing to fall back from. The floor makes the
    // pathological case a short clip instead of a silent one.
    const MIN_PLAY_SEC = 0.2;
    const endSec = Math.min(
      Math.max((endMs - clip.fragmentStartMs) / 1000, from + MIN_PLAY_SEC),
      bufferedEnd,
    );
    const onTime = () => {
      if (audio.currentTime >= endSec) {
        audio.removeEventListener("timeupdate", onTime);
        cleanup();
      }
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", cleanup, { once: true });
    // play() rejects under an autoplay policy — several awaits after the user's
    // keypress, WebKit may no longer count this as user-initiated. Let it
    // propagate so the caller falls back to speech rather than going quiet.
    signal?.throwIfAborted();
    await audio.play();
    signal?.throwIfAborted();
    return { stop: cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** Longest we will wait for a clip before giving up and letting the caller
 *  speak instead.
 *
 *  Was 4 s, chosen when a stalled attempt looked identical to a broken button.
 *  That is no longer the trade: the caller shows the button as loading, so a
 *  wait is legible and only a HANG needs cutting short. Meanwhile a cold
 *  episode measured around five seconds in the Tauri webview — comfortably
 *  over the old limit — so the timeout was converting working-but-slow
 *  playback into synthetic speech, which is the worse of the two outcomes and
 *  the one the learner cannot tell from a real failure.
 *
 *  Ten seconds is past any legitimate fetch (three range requests, ~170 KB
 *  total) while still bounding the silent-hang case MSE can produce. */
export const CLIP_TIMEOUT_MS = 10_000;

/**
 * Everything between "I want to hear this line" and sound, with the guarantee
 * that it either plays, or FAILS — never hangs.
 *
 * That guarantee is the point. MSE has several ways to stall silently: an
 * `updateend` that never arrives, a `sourceopen` on a detached element, a
 * buffer that drops every frame. Any of those left the reviewer with a dead
 * key and no fallback, which is worse than the glitchy audio it replaced. A
 * rejected promise the caller can hear is strictly better than a pending one.
 */
export async function playLineClip(
  meta: EpisodeAudioMeta,
  fetchRange: RangeFetcher,
  startMs: number,
  endMs: number,
  cached?: Promise<ClipBytes | null>,
  signal?: AbortSignal,
): Promise<PlayingClip> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new Error("clip timed out"));
  }, CLIP_TIMEOUT_MS);
  const stopped = new Promise<never>((_, reject) =>
    controller.signal.addEventListener(
      "abort",
      () => reject(controller.signal.reason),
      { once: true },
    ),
  );
  try {
    // Cached bytes can also be in use by the next card. Cancel this
    // playback without discarding a shared download.
    const clip = await Promise.race([
      cached ?? fetchClip(meta, fetchRange, startMs, endMs),
      stopped,
    ]);
    controller.signal.throwIfAborted();
    if (!clip) throw new Error("clip not placeable");
    return await Promise.race([
      playClip(clip, startMs, endMs, undefined, controller.signal),
      stopped,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
