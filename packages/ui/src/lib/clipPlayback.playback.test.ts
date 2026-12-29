import { describe, expect, it, vi } from "vitest";
import {
  CLIP_TIMEOUT_MS,
  playClip,
  playLineClip,
  type ClipBytes,
  type RangeFetcher,
} from "./clipPlayback";
import { clipFailureReason } from "../views/ReviewView";

describe("clipFailureReason", () => {
  // What leaves the device for a third party. Messages can carry an episode
  // id, a URL, or a vendor's wording; a code carries none of that AND
  // aggregates, which a message never does.
  it("names the transport bug that took four rounds to find", () => {
    // A CORS rejection is a bare TypeError with no status and no detail —
    // WebKit says "Load failed", Chromium "Failed to fetch". Distinguishing
    // it from a format problem is the entire diagnosis.
    expect(clipFailureReason(new TypeError("Load failed"))).toBe("transport");
    expect(clipFailureReason(new TypeError("Failed to fetch"))).toBe(
      "transport",
    );
  });

  it("separates the four ways this path actually fails", () => {
    expect(clipFailureReason(new Error("not fragmented"))).toBe("no_index");
    expect(clipFailureReason(new Error("clip not placeable"))).toBe("no_index");
    expect(
      clipFailureReason(new Error("clip decoded to an empty buffer")),
    ).toBe("decode");
    expect(clipFailureReason(new Error("clip timed out"))).toBe("timeout");
    expect(clipFailureReason(new Error("episode audio 404"))).toBe(
      "http_error",
    );
  });

  it("falls back to a code, never to the message", () => {
    // The failure mode that matters: an unrecognised error must not leak its
    // text into an analytics property.
    const reason = clipFailureReason(
      new Error("GO! Vive a tu manera/S01E03 exploded"),
    );
    expect(reason).toBe("other");
    expect(reason).not.toContain("Vive");
  });

  it("survives a non-Error being thrown", () => {
    expect(clipFailureReason("Load failed")).toBe("transport");
    expect(clipFailureReason(undefined)).toBe("other");
  });
});

describe("playClip rebases the clip to time zero", () => {
  /** A SourceBuffer/MediaSource pair thin enough to observe what playClip does
   *  to the timeline. jsdom has no MSE, so the contract is asserted here. */
  function fakeMse() {
    const appended: Uint8Array[] = [];
    const sb = {
      timestampOffset: 0,
      mode: "segments",
      buffered: { length: 1, end: () => 2.02 },
      appendBuffer(chunk: Uint8Array) {
        appended.push(chunk);
        queueMicrotask(() => sb.dispatch("updateend"));
      },
      listeners: {} as Record<string, Array<() => void>>,
      addEventListener(n: string, f: () => void) {
        (sb.listeners[n] ??= []).push(f);
      },
      removeEventListener(n: string, f: () => void) {
        sb.listeners[n] = sb.listeners[n]?.filter((fn) => fn !== f) ?? [];
      },
      dispatch(n: string) {
        for (const f of sb.listeners[n] ?? []) f();
        sb.listeners[n] = [];
      },
    };
    const media = {
      readyState: "open",
      addSourceBuffer: () => sb,
      endOfStream: vi.fn(),
      // Fires SYNCHRONOUSLY, reproducing the race that made this intermittent:
      // a listener attached after `src` is set misses the event and the whole
      // attempt hangs — no sound, no error, nothing to fall back from.
      addEventListener(_n: string, f: () => void) {
        f();
      },
      removeEventListener() {},
    };
    return { sb, media, appended };
  }

  it("shifts the fetched fragment to 0 and seeks relative to it", async () => {
    // The founder's bug: a fragment from 91 s into an episode carries ~91 s
    // timestamps, so the buffer held 2 s of audio behind a 91-second void.
    // WebKit tried to play the hole and the result stuttered into
    // unintelligibility. Rebasing makes the buffer contiguous from sample 0.
    const { sb, media, appended } = fakeMse();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMs = g.MediaSource;
    const prevUrl = g.URL;
    g.MediaSource = function () {
      return media;
    };
    g.URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };

    const audio = {
      currentTime: 0,
      src: "",
      play: vi.fn(async () => {}),
      pause: vi.fn(),
      // `cleanup` releases the element (removeAttribute + load), so a stub
      // without them throws from the teardown path and masks the real error.
      load: vi.fn(),
      removeAttribute: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    await playClip(
      {
        init: new Uint8Array([1]),
        fragments: new Uint8Array([2]),
        fragmentStartMs: 90_883,
      },
      90_920,
      92_260,
      audio,
    );

    // `sequence` mode lays the segment down at 0 and IGNORES the ~91 s
    // timestamps inside it. Expressing the same intent as a negative
    // `timestampOffset` depends on the arithmetic landing exactly: undershoot
    // by a hair and the leading frames adjust to a negative time and are
    // dropped — which is silence, not a stutter, and nothing to fall back from.
    expect(sb.mode).toBe("sequence");
    // ...so the seek is a fraction of a second in, not 91 seconds in.
    expect(audio.currentTime).toBeCloseTo(0.037, 3);
    expect(appended).toHaveLength(2); // init, then the fragments
    g.MediaSource = prevMs;
    g.URL = prevUrl;
  });

  it("releases the element on stop, not just pauses it", async () => {
    // After a session ended, the play/pause key on the keyboard resurrected
    // the last clip: a paused <audio> that still has a src remains the
    // system's current media target. Pausing is not releasing.
    const { media } = fakeMse();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMs = g.MediaSource;
    const prevUrl = g.URL;
    const revoked: string[] = [];
    g.MediaSource = function () {
      return media;
    };
    g.URL = {
      createObjectURL: () => "blob:x",
      revokeObjectURL: (u: string) => revoked.push(u),
    };

    const calls: string[] = [];
    const audio = {
      currentTime: 0,
      src: "blob:x",
      play: vi.fn(async () => {}),
      pause: vi.fn(() => calls.push("pause")),
      load: vi.fn(() => calls.push("load")),
      removeAttribute: vi.fn((a: string) => calls.push(`removeAttribute:${a}`)),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    const playing = await playClip(
      {
        init: new Uint8Array([1]),
        fragments: new Uint8Array([2]),
        fragmentStartMs: 90_883,
      },
      90_920,
      92_260,
      audio,
    );
    playing.stop();

    expect(calls).toEqual(["pause", "removeAttribute:src", "load"]);
    expect(revoked).toEqual(["blob:x"]); // and the blob is not leaked
    playing.stop(); // idempotent — a second stop must not re-run any of it
    expect(calls).toHaveLength(3);

    g.MediaSource = prevMs;
    g.URL = prevUrl;
  });

  it("never stops before it starts", async () => {
    // The seek can be clamped to the buffer end (a short fetch, or arithmetic
    // that is off). With `endSec` computed purely from the line, `timeupdate`
    // then fires once and pauses instantly — no sound, no error, and a
    // RESOLVED promise, so the caller cannot fall back. The founder heard
    // exactly this: silence, and not even TTS after the timeout.
    const { sb, media } = fakeMse();
    sb.buffered = { length: 1, end: () => 0.5 }; // shorter than the line
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMs = g.MediaSource;
    const prevUrl = g.URL;
    g.MediaSource = function () {
      return media;
    };
    g.URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };

    let stopAt = 0;
    const audio = {
      currentTime: 0,
      src: "",
      play: vi.fn(async () => {}),
      pause: vi.fn(),
      addEventListener: vi.fn((n: string, f: () => void) => {
        if (n === "timeupdate") {
          // Fire at the seek position: it must NOT already be past the end.
          (audio as unknown as { currentTime: number }).currentTime = stopAt;
          f();
        }
      }),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    // A line reaching 3 s, but only 0.5 s buffered — the clamped case.
    await playClip(
      {
        init: new Uint8Array([1]),
        fragments: new Uint8Array([2]),
        fragmentStartMs: 0,
      },
      400,
      3_000,
      audio,
    );
    stopAt = audio.currentTime;
    expect(audio.pause).not.toHaveBeenCalled();
    g.MediaSource = prevMs;
    g.URL = prevUrl;
  });

  it("rejects rather than hangs when every frame is dropped", async () => {
    // An empty buffer must be an ERROR. Resolving here is what produced the
    // worst symptom of all: a dead key, no sound, and nothing for the caller
    // to fall back from.
    const { sb, media } = fakeMse();
    sb.buffered = { length: 0, end: () => 0 };
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMs = g.MediaSource;
    const prevUrl = g.URL;
    g.MediaSource = function () {
      return media;
    };
    g.URL = { createObjectURL: () => "blob:x", revokeObjectURL: () => {} };

    const audio = {
      currentTime: 0,
      src: "",
      play: vi.fn(async () => {}),
      pause: vi.fn(),
      // `cleanup` releases the element (removeAttribute + load), so a stub
      // without them throws from the teardown path and masks the real error.
      load: vi.fn(),
      removeAttribute: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    await expect(
      playClip(
        {
          init: new Uint8Array([1]),
          fragments: new Uint8Array([2]),
          fragmentStartMs: 0,
        },
        0,
        1_000,
        audio,
      ),
    ).rejects.toThrow(/empty buffer/);
    expect(audio.play).not.toHaveBeenCalled();
    g.MediaSource = prevMs;
    g.URL = prevUrl;
  });
});

describe("playLineClip never hangs", () => {
  it("times out instead of leaving the caller waiting forever", async () => {
    // MSE has several ways to stall silently — an `updateend` that never
    // arrives, a `sourceopen` already missed, a detached element. Any of them
    // used to leave the reviewer with a dead key. A rejection the caller can
    // hear as speech beats a promise that never settles.
    vi.useFakeTimers();
    const meta = {
      init: new Uint8Array(),
      index: { entries: [], timescale: 44100 },
      totalSize: 0,
      mediaEnd: 0,
    };
    const stuck = (() =>
      new Promise<never>(() => {})) as unknown as RangeFetcher;
    const p = playLineClip(meta, stuck, 0, 1_000);
    const assertion = expect(p).rejects.toThrow(/timed out|not placeable/);
    await vi.advanceTimersByTimeAsync(CLIP_TIMEOUT_MS + 100);
    await assertion;
    vi.useRealTimers();
  });

  it("cannot start a late clip after its timeout", async () => {
    vi.useFakeTimers();
    const audio = vi.fn();
    vi.stubGlobal("Audio", audio);
    const meta = {
      init: new Uint8Array(),
      index: { entries: [], timescale: 44100 },
      totalSize: 0,
      mediaEnd: 0,
    };
    let release!: (bytes: ClipBytes) => void;
    const cached = new Promise<ClipBytes>((done) => {
      release = done;
    });
    try {
      const result = playLineClip(meta, vi.fn(), 0, 1000, cached);
      const rejected = expect(result).rejects.toThrow("clip timed out");
      await vi.advanceTimersByTimeAsync(CLIP_TIMEOUT_MS + 10);
      await rejected;
      release({
        init: new Uint8Array(1),
        fragments: new Uint8Array(1),
        fragmentStartMs: 0,
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(audio).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("uses a prefetched clip instead of fetching again", async () => {
    // If the warm-up did not remove the fetch from the keypress path it
    // bought nothing — it just moved ~98 KB of traffic earlier AND kept the
    // wait. The stuck fetcher makes a second request impossible to miss: it
    // would hang, and the timeout would fire.
    const meta = {
      init: new Uint8Array(),
      index: { entries: [], timescale: 44100 },
      totalSize: 0,
      mediaEnd: 0,
    };
    const stuck = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RangeFetcher;
    // A prefetch that resolved to "not placeable" still SHORT-CIRCUITS —
    // proving the fetcher was never consulted, without needing a live MSE.
    await expect(
      playLineClip(meta, stuck, 0, 1_000, Promise.resolve(null)),
    ).rejects.toThrow(/not placeable/);
    expect(stuck).not.toHaveBeenCalled();
  });
});
