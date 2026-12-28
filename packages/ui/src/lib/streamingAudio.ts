// The re-listen player's audio path: our own streaming loader over Media
// Source Extensions, instead of `<audio src>`.
//
// `<audio src>` leaves loading to each browser, and with fragmented MP4 every
// engine does something different and something wrong: desktop Chrome and
// WebKit download the whole file before playing, Android Chrome grows the
// duration as fragments arrive, Firefox reports the full length but can only
// seek into what it has scanned — dragging to the middle snaps back near the
// start. Owning the requests makes them all behave the same:
//
//   head + tail  init segment, `sidx` length, `mfra` fragment index
//   duration     declared up front — the element knows the full length
//   fragments    fetched from the PLAYHEAD onward: one fragment first (sound
//                within one round trip), then chunks that grow with the
//                cushion (64 → 256 KB), a few minutes ahead at most; a seek
//                abandons the chunk in flight and starts fetching at the target
//
// Every scheduling decision is a pure function of what is actually buffered
// (streamSchedule.ts), so seeks, aborted requests and the browser's own
// evictions (Safari's ManagedMediaSource) are all just "a gap at the
// playhead". It works the same on every source the range fetcher reaches:
// the local daemon, Drive through the service worker, Drive from the desktop.
//
// `start()` resolves false when the file can't be streamed (a plain MP4, no
// MSE at all); the caller then plays it through `<audio src>` as before.

import {
  CLIP_MIME,
  readEpisodeAudioMeta,
  type EpisodeAudioMeta,
  type RangeFetcher,
} from "./clipPlayback";
import {
  chunkBudget,
  hasFinalFragment,
  planEviction,
  planFetch,
  streamDuration,
  type StreamLayout,
} from "./streamSchedule";

type MediaSourceCtor = typeof MediaSource;

/** The MediaSource flavour to use: the standard one wherever it exists, else
 *  Apple's ManagedMediaSource (iPhone/iPad, iOS 17.1+). */
function mediaSourceCtor(): { Ctor: MediaSourceCtor; managed: boolean } | null {
  const g = globalThis as {
    MediaSource?: MediaSourceCtor;
    ManagedMediaSource?: MediaSourceCtor;
  };
  for (const [Ctor, managed] of [
    [g.MediaSource, false],
    [g.ManagedMediaSource, true],
  ] as const) {
    try {
      if (
        Ctor &&
        typeof Ctor.isTypeSupported === "function" &&
        Ctor.isTypeSupported(CLIP_MIME)
      ) {
        return { Ctor, managed };
      }
    } catch {
      // keep looking
    }
  }
  return null;
}

/** Audio kept buffered ahead of the playhead. More while the page is hidden:
 *  a screen-off phone runs our code rarely (SV-59), and the buffer must carry
 *  playback between those moments. ~8 KB/s of AAC: 5 minutes ≈ 2.4 MB. */
const LOOKAHEAD_SEC = 120;
const LOOKAHEAD_HIDDEN_SEC = 300;
/** Kept behind the playhead, so a short rewind is instant. */
const BEHIND_SEC = 60;
/**
 * Buffered islands this far ahead are dropped (left over after a seek back).
 */
const AHEAD_KEEP_SEC = 600;
/** Re-check cadence, on top of the media events that drive it. */
const TICK_MS = 2000;
const RANGE_TIMEOUT_MS = 30_000;
/** Backoff between failed fetches; past the last, the caller falls back. */
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

export interface StreamingAudioOptions {
  /** The library's length, used when the file has no `sidx` to declare it. */
  knownDurationMs: number;
  /** Fetching keeps failing: the caller should fall back to `<audio src>`. */
  onFatal: (error: unknown) => void;
}

function rangesOf(tr: TimeRanges): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < tr.length; i++) out.push([tr.start(i), tr.end(i)]);
  return out;
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException
    ? e.name === "AbortError"
    : (e as { name?: unknown })?.name === "AbortError";
}

function isQuota(e: unknown): boolean {
  return (e as { name?: unknown })?.name === "QuotaExceededError";
}

export class StreamingAudio {
  /** Can this browser stream at all? */
  static supported(): boolean {
    return mediaSourceCtor() !== null;
  }

  private meta: EpisodeAudioMeta | null = null;
  private layout: StreamLayout | null = null;
  private ms: MediaSource | null = null;
  private sb: SourceBuffer | null = null;
  private url: string | null = null;
  private inflight: AbortController | null = null;
  private busy = false;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private destroyed = false;
  /** Bumped by every (re)attach: work from an older MediaSource is dropped. */
  private generation = 0;
  /** Shrinks on a quota error, so the buffer fits what the browser allows. */
  private lookaheadScale = 1;
  private readonly unlisten: Array<() => void> = [];

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly fetchRange: RangeFetcher,
    private readonly opts: StreamingAudioOptions,
  ) {}

  /** Read the file's layout and attach. False: not streamable here. */
  async start(): Promise<boolean> {
    const flavour = mediaSourceCtor();
    if (!flavour) return false;
    const meta = await readEpisodeAudioMeta(this.fetchRange);
    if (!meta || meta.index.entries.length === 0 || this.destroyed)
      return false;
    const { entries, timescale } = meta.index;
    this.meta = meta;
    this.layout = {
      starts: entries.map((e) => e.timeTicks / timescale),
      offsets: entries.map((e) => e.moofOffset),
      mediaEnd: meta.mediaEnd,
      duration: streamDuration(
        meta.index,
        meta.sidx ?? null,
        this.opts.knownDurationMs,
      ),
    };
    this.listen();
    this.attach();
    return true;
  }

  /** Duration declared by a valid up-front sidx, in milliseconds. */
  get declaredDurationMs(): number | null {
    const sidx = this.meta?.sidx;
    if (this.layout && sidx && sidx.ticks > 0 && sidx.timescale > 0)
      return this.layout.duration * 1000;
    return null;
  }

  /** The stream has an index but no declared duration. */
  usesDurationHint(): boolean {
    return this.meta !== null && this.declaredDurationMs === null;
  }

  async extendDurationHint(durationMs: number): Promise<void> {
    if (durationMs <= this.opts.knownDurationMs || !Number.isFinite(durationMs))
      return;
    this.opts.knownDurationMs = durationMs;
    const { layout, ms, sb } = this;
    if (
      !this.usesDurationHint() ||
      !layout ||
      durationMs / 1000 <= layout.duration
    )
      return;
    layout.duration = durationMs / 1000;

    if (!ms || !sb) return; // sourceopen will use the updated layout
    while (this.ms === ms && ms.readyState === "open" && sb.updating)
      await this.idle(sb);
    if (
      this.ms === ms &&
      ms.readyState === "open" &&
      ms.duration < layout.duration
    ) {
      try {
        ms.duration = layout.duration;
      } catch (e) {
        this.opts.onFatal(e);
      }
    }
  }

  /** A fresh MediaSource on the same element — the recovery path, where
   *  `<audio src>` would call `load()`. The layout is not re-read. */
  restart(): void {
    if (this.destroyed || !this.meta) return;
    this.detach();
    this.failures = 0;
    this.attach();
  }

  /** Stop everything and release the element. Idempotent. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const off of this.unlisten.splice(0)) off();
    if (this.tick !== null) clearInterval(this.tick);
    // A failed probe can leave the existing fallback URL in use.
    const ownsSource = this.url !== null && this.audio.src === this.url;
    this.detach();
    if (!ownsSource) return;
    this.audio.removeAttribute("src");
    try {
      this.audio.load();
    } catch {
      // a detached element may refuse; nothing left to release
    }
  }

  private listen(): void {
    const on = (target: EventTarget, name: string, fn: () => void) => {
      target.addEventListener(name, fn);
      this.unlisten.push(() => target.removeEventListener(name, fn));
    };
    const pump = () => this.pump();
    // A seek abandons the chunk in flight: it is for where the playhead WAS.
    on(this.audio, "seeking", () => {
      this.inflight?.abort();
      setTimeout(pump, 0);
    });
    for (const name of [
      "loadedmetadata",
      "timeupdate",
      "waiting",
      "playing",
      "progress",
    ])
      on(this.audio, name, pump);
    if (typeof document !== "undefined") on(document, "visibilitychange", pump);
    this.tick = setInterval(pump, TICK_MS);
  }

  private attach(): void {
    const flavour = mediaSourceCtor();
    if (!flavour) return;
    const generation = ++this.generation;
    const ms = new flavour.Ctor();
    this.ms = ms;
    if (flavour.managed) {
      // Required for ManagedMediaSource (it has no AirPlay path of its own),
      // and it tells us when the system wants data.
      (
        this.audio as HTMLAudioElement & { disableRemotePlayback: boolean }
      ).disableRemotePlayback = true;
      ms.addEventListener("startstreaming", () => this.pump());
    }
    ms.addEventListener(
      "sourceopen",
      () => {
        if (
          generation !== this.generation ||
          this.destroyed ||
          !this.meta ||
          !this.layout
        )
          return;
        void (async () => {
          try {
            const sb = ms.addSourceBuffer(CLIP_MIME);
            // Fragments carry their own decode times: placed where they
            // belong, whatever order they arrive in.
            sb.mode = "segments";
            ms.duration = this.layout!.duration;
            this.sb = sb;
            await this.append(sb, this.meta!.init);
            this.pump();
          } catch (e) {
            // The init itself was refused: nothing a retry can fix. Fall back.
            if (generation === this.generation && !this.destroyed)
              this.opts.onFatal(e);
          }
        })();
      },
      { once: true },
    );
    this.url = URL.createObjectURL(ms);
    this.audio.src = this.url;
  }

  private detach(): void {
    this.generation++;
    this.busy = false;
    this.inflight?.abort();
    this.inflight = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.sb = null;
    this.ms = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }

  private async append(sb: SourceBuffer, bytes: Uint8Array): Promise<void> {
    await this.idle(sb);
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        sb.removeEventListener("updateend", done);
        sb.removeEventListener("error", fail);
        resolve();
      };
      const fail = () => {
        sb.removeEventListener("updateend", done);
        sb.removeEventListener("error", fail);
        reject(new Error("SourceBuffer append failed"));
      };
      sb.addEventListener("updateend", done);
      sb.addEventListener("error", fail);
      try {
        sb.appendBuffer(bytes as unknown as BufferSource);
      } catch (e) {
        sb.removeEventListener("updateend", done);
        sb.removeEventListener("error", fail);
        reject(e);
      }
    });
  }

  private idle(sb: SourceBuffer): Promise<void> {
    return sb.updating
      ? new Promise((r) =>
          sb.addEventListener("updateend", () => r(), { once: true }),
        )
      : Promise.resolve();
  }

  private async evict(sb: SourceBuffer, behindSec: number): Promise<void> {
    for (const [s, e] of planEviction(
      rangesOf(sb.buffered),
      this.audio.currentTime,
      { behindSec, aheadSec: AHEAD_KEEP_SEC },
    )) {
      if (e <= s) continue;
      await this.idle(sb);
      sb.remove(s, e);
      await this.idle(sb);
    }
  }

  private lookahead(): number {
    const hidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    return (
      (hidden ? LOOKAHEAD_HIDDEN_SEC : LOOKAHEAD_SEC) * this.lookaheadScale
    );
  }

  /** The last fragment is buffered: tell the element the stream is complete,
   *  so playback ends there instead of waiting for more. */
  private maybeEnd(ms: MediaSource, sb: SourceBuffer): void {
    const haveLast = hasFinalFragment(this.layout!, rangesOf(sb.buffered));
    if (haveLast && ms.readyState === "open" && !sb.updating) {
      try {
        ms.endOfStream();
      } catch {
        // already ended / closing
      }
    }
  }

  // A suspended network request may never settle, even after abort. Release
  // the pump on seek or timeout so normal backoff and fallback still work.
  private async fetchChunk(start: number, end: number) {
    const ac = new AbortController();
    this.inflight = ac;
    const timeout = setTimeout(
      () => ac.abort(new Error("Audio range request timed out")),
      RANGE_TIMEOUT_MS,
    );
    try {
      return await Promise.race([
        this.fetchRange(start, end, ac.signal),
        new Promise<never>((_, reject) => {
          ac.signal.addEventListener("abort", () => reject(ac.signal.reason), {
            once: true,
          });
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      if (this.inflight === ac) this.inflight = null;
    }
  }

  private async pump(): Promise<void> {
    const { ms, sb, layout } = this;
    if (
      this.busy ||
      this.destroyed ||
      !ms ||
      !sb ||
      !layout ||
      this.retryTimer !== null
    )
      return;
    if (ms.readyState === "closed") return;
    const managed = (ms as MediaSource & { streaming?: boolean }).streaming;
    const generation = this.generation;
    this.busy = true;
    try {
      for (;;) {
        if (generation !== this.generation || this.destroyed) return;
        const t = this.audio.currentTime;
        const here = rangesOf(sb.buffered).find(
          ([s, e]) => s <= t + 0.05 && e > t,
        );
        const plan = planFetch(layout, rangesOf(sb.buffered), t, {
          lookaheadSec: this.lookahead(),
          chunkBytes: chunkBudget(here ? here[1] - t : 0),
          startBytes: 1, // one fragment: sound as soon as possible
        });
        if (!plan) {
          this.maybeEnd(ms, sb);
          return;
        }
        // ManagedMediaSource asks us to hold off; honour it unless the
        // playhead has nothing to play.
        const starving = !rangesOf(sb.buffered).some(
          ([s, e]) => s <= t + 0.05 && e > t + 0.5,
        );
        if (managed === false && !starving) return;

        await this.evict(sb, BEHIND_SEC);
        if (generation !== this.generation || this.destroyed) return;
        const { bytes } = await this.fetchChunk(plan.start, plan.endByte);
        if (generation !== this.generation || this.destroyed) return;
        try {
          await this.append(sb, bytes);
        } catch (e) {
          if (!isQuota(e)) throw e;
          // Over the browser's buffer limit: keep less behind and ahead, retry.
          await this.evict(sb, 5);
          this.lookaheadScale = Math.max(0.25, this.lookaheadScale / 2);
          await this.append(sb, bytes);
        }
        if (generation !== this.generation || this.destroyed) return;
        if (plan.end === layout.starts.length && this.usesDurationHint()) {
          // The catalog can overestimate the final fragment. Only trust a
          // measured end after the last bytes have actually been appended.
          const ranges = sb.buffered;
          const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
          if (end > layout.starts[plan.end - 1]) layout.measuredEnd = end;
        }
        this.failures = 0;
      }
    } catch (e) {
      if (generation !== this.generation || this.destroyed) return;
      if (isAbort(e)) {
        // a seek: plan again from the new playhead
        setTimeout(() => this.pump(), 0);
        return;
      }
      // The element itself failed (decode error, closed source): PlayerView's
      // error handling and recovery own that.
      if (this.audio.error || (ms.readyState as string) === "closed") return;
      this.failed(e);
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  private failed(e: unknown): void {
    const delay = RETRY_MS[this.failures];
    this.failures++;
    if (delay === undefined) {
      this.opts.onFatal(e);
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.pump();
    }, delay);
  }
}
