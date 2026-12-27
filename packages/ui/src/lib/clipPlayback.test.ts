import { describe, expect, it, vi } from "vitest";
import {
  CLIP_TIMEOUT_MS,
  ClipBytesCache,
  EpisodeAudioCache,
  fetchClip,
  loadClip,
  playClip,
  playLineClip,
  readEpisodeAudioMeta,
  StaleAudioMetaError,
  type ClipBytes,
  type RangeFetcher,
} from "./clipPlayback";
import {
  REAL_FILE_SIZE,
  REAL_INIT,
  REAL_MFRA,
  REAL_MFRA_OFFSET,
} from "./__fixtures__/realFragmentedMp4";
import { clipFailureReason } from "../views/ReviewView";

/**
 * A stand-in for the real episode: its actual init segment at the front, its
 * actual mfra index at the back, zeros for the audio in between. Every offset
 * the parser follows is therefore a real one, so this exercises the range
 * PLANNING end to end without a network or a 3 MB fixture.
 */
function fakeFile(): Uint8Array {
  const f = new Uint8Array(REAL_FILE_SIZE);
  f.set(REAL_INIT, 0);
  // A moof immediately after the init segment, where the index says one is.
  f.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], REAL_INIT.byteLength);
  f.set(REAL_MFRA, REAL_MFRA_OFFSET);
  return f;
}

function fetcherOver(
  file: Uint8Array,
): RangeFetcher & { calls: Array<[number, number]> } {
  const calls: Array<[number, number]> = [];
  const fn = (async (start: number, end: number) => {
    calls.push([start, end]);
    return { bytes: file.subarray(start, end + 1), totalSize: file.byteLength };
  }) as RangeFetcher & { calls: Array<[number, number]> };
  fn.calls = calls;
  return fn;
}

describe("readEpisodeAudioMeta", () => {
  it("reads the init segment and index in two range requests", () => {
    const fetch = fetcherOver(fakeFile());
    return readEpisodeAudioMeta(fetch).then((meta) => {
      expect(meta).not.toBeNull();
      expect(meta!.init.byteLength).toBe(709);
      expect(meta!.index.entries).toHaveLength(95);
      expect(meta!.index.timescale).toBe(44100);
      expect(meta!.totalSize).toBe(REAL_FILE_SIZE);
      // Media STOPS at the index — appending mfra to a SourceBuffer would be
      // feeding the table of contents to the decoder.
      expect(meta!.mediaEnd).toBe(REAL_MFRA_OFFSET);

      expect(fetch.calls).toHaveLength(2);
      // Head is small and the tail is bounded — neither may creep toward
      // "just fetch the file", which is the cost this exists to avoid.
      const [headStart, headEnd] = fetch.calls[0];
      expect(headStart).toBe(0);
      expect(headEnd - headStart).toBeLessThan(8192);
      const [tailStart, tailEnd] = fetch.calls[1];
      expect(tailEnd).toBe(REAL_FILE_SIZE - 1);
      expect(tailEnd - tailStart).toBeLessThan(70_000);
    });
  });

  it(
    "returns null for a plain " + "(unfragmented) MP4 instead of guessing",
    async () => {
      // An un-migrated Drive file. The caller must fall back, not fetch
      // garbage.
      const plain = new Uint8Array(REAL_FILE_SIZE);
      plain.set(REAL_INIT, 0);
      expect(await readEpisodeAudioMeta(fetcherOver(plain))).toBeNull();
    },
  );

  it("returns null when the index is missing", async () => {
    // Fragmented but written with skip_trailer: no random-access index, so
    // cheap seeking is impossible and the caller should use another path.
    const f = fakeFile();
    f.fill(0, REAL_MFRA_OFFSET);
    expect(await readEpisodeAudioMeta(fetcherOver(f))).toBeNull();
  });
});

describe("readEpisodeAudioMeta — long episodes and the declared length", () => {
  /** An mfra with `n` v1 tfra entries (19 bytes each) — big enough, for a
   *  long episode, to overflow the 64 KB tail read. */
  function bigMfra(n: number, firstOffset: number): Uint8Array {
    const tfraSize = 12 + 4 + 4 + 4 + 19 * n;
    const size = 8 + tfraSize + 16;
    const b = new Uint8Array(size);
    const v = new DataView(b.buffer);
    v.setUint32(0, size);
    b.set([0x6d, 0x66, 0x72, 0x61], 4); // mfra
    v.setUint32(8, tfraSize);
    b.set([0x74, 0x66, 0x72, 0x61], 12); // tfra
    v.setUint32(16, 0x01000000); // v1
    v.setUint32(20, 1); // track
    v.setUint32(24, 0); // 1-byte traf/trun/sample numbers
    v.setUint32(28, n);
    for (let i = 0; i < n; i++) {
      const at = 32 + 19 * i;
      v.setBigUint64(at, BigInt(i * 88200));
      v.setBigUint64(at + 8, BigInt(firstOffset + i * 16_000));
      b[at + 16] = 1;
      b[at + 17] = 1;
      b[at + 18] = 1;
    }
    const mfro = 8 + tfraSize;
    v.setUint32(mfro, 16);
    b.set([0x6d, 0x66, 0x72, 0x6f], mfro + 4);
    v.setUint32(mfro + 12, size);
    return b;
  }

  it(
    "reads the whole index even when " + "it is bigger than the tail read",
    async () => {
      const n = 4000; // ~2 h 13 min of 2 s fragments; mfra ≈ 76 KB
      const mfra = bigMfra(n, 709);
      expect(mfra.byteLength).toBeGreaterThan(64 * 1024);
      const mediaEnd = 709 + n * 16_000;
      const file = new Uint8Array(mediaEnd + mfra.byteLength);
      file.set(REAL_INIT);
      file.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], 709); // first moof
      file.set(mfra, mediaEnd);
      const meta = await readEpisodeAudioMeta(fetcherOver(file));
      expect(meta?.index.entries).toHaveLength(n);
      expect(meta?.mediaEnd).toBe(mediaEnd);
    },
  );

  it(
    "returns the sidx's declared " + "length when the file carries one",
    async () => {
      const sidx = new Uint8Array(40 + 12);
      const v = new DataView(sidx.buffer);
      v.setUint32(0, sidx.byteLength);
      sidx.set([0x73, 0x69, 0x64, 0x78], 4);
      v.setUint32(8, 0x01000000);
      v.setUint32(16, 44100);
      v.setUint16(38, 1);
      v.setUint32(44, 190 * 44100);
      const mfra = REAL_MFRA;
      const file = new Uint8Array(
        REAL_MFRA_OFFSET + sidx.byteLength + mfra.byteLength,
      );
      file.set(REAL_INIT);
      file.set(sidx, 709);
      file.set(mfra, REAL_MFRA_OFFSET + sidx.byteLength);
      const meta = (await readEpisodeAudioMeta(fetcherOver(file)))!;
      expect(meta.init.byteLength).toBe(709); // the index is not init data
      expect(meta.sidx).toEqual({ ticks: 190 * 44100, timescale: 44100 });
    },
  );
});

describe("fetchClip", () => {
  it("pulls a small range for a few seconds of audio", async () => {
    const file = fakeFile();
    const fetch = fetcherOver(file);
    const meta = (await readEpisodeAudioMeta(fetch))!;
    fetch.calls.length = 0;

    const clip = (await fetchClip(meta, fetch, 60_000, 63_000))!;
    expect(clip).not.toBeNull();
    expect(fetch.calls).toHaveLength(1);
    const [start, end] = fetch.calls[0];
    expect(end - start).toBeLessThan(200_000);
    // The whole claim of the format change, asserted as a ratio.
    expect((end - start) / REAL_FILE_SIZE).toBeLessThan(0.07);
    // Starts on a fragment at or before the requested moment: the decoder
    // needs the run-up, and starting late would clip the front off the line.
    expect(clip.fragmentStartMs).toBeLessThanOrEqual(60_000);
    expect(clip.init.byteLength).toBe(709);
  });

  it("never reads past the start of the index", async () => {
    // A clip in the FINAL fragment has no following moof to bound it. The
    // range must stop at mfra rather than running to the end of the file.
    const fetch = fetcherOver(fakeFile());
    const meta = (await readEpisodeAudioMeta(fetch))!;
    fetch.calls.length = 0;
    await fetchClip(meta, fetch, 189_000, 191_000);
    const [, end] = fetch.calls[0];
    expect(end).toBeLessThan(REAL_MFRA_OFFSET);
  });

  it("returns null for an unplaceable range rather than fetching", async () => {
    const fetch = fetcherOver(fakeFile());
    const meta = (await readEpisodeAudioMeta(fetch))!;
    fetch.calls.length = 0;
    expect(await fetchClip(meta, fetch, 5_000, 5_000)).toBeNull();
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("EpisodeAudioCache", () => {
  it("probes each episode once", async () => {
    const cache = new EpisodeAudioCache();
    const good = vi.fn(fetcherOver(fakeFile()));
    await Promise.all([
      cache.get("ep1", good as never),
      cache.get("ep1", good as never),
      cache.get("ep1", good as never),
    ]);
    // Two calls for ONE probe (head + tail), not six for three.
    expect(good).toHaveBeenCalledTimes(2);
  });

  it("caches a permanent 'no index' answer", async () => {
    // An unfragmented file will not become fragmented while the session is
    // open. Re-probing it once per card would cost two round trips each to
    // learn the same thing.
    const cache = new EpisodeAudioCache();
    const plain = new Uint8Array(REAL_FILE_SIZE);
    plain.set(REAL_INIT, 0);
    const fetch = vi.fn(fetcherOver(plain));
    expect((await cache.get("ep", fetch as never)).meta).toBeNull();
    expect((await cache.get("ep", fetch as never)).meta).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1); // head only — no moof, so it stops
  });

  it(
    "retries after a fetch that THREW, " + "so one bad moment is not permanent",
    async () => {
      // The failure this exists for: an episode is probed while `condense` is
      // still writing it, the fetch fails, and every card from that episode
      // then played synthetic speech for the rest of the session — while the
      // very same episode played perfectly in the library. Nothing about the
      // episode was wrong; the probe was just early.
      const cache = new EpisodeAudioCache();
      let live = false;
      const real = fetcherOver(fakeFile());
      const flaky = vi.fn(async (start: number, end: number) => {
        if (!live) throw new Error("episode audio 404");
        return real(start, end);
      });

      const first = await cache.get("ep", flaky as never);
      expect(first.meta).toBeNull();
      // The REASON survives: reporting a failed fetch as "not fragmented" is a
      // claim about the file, and it cost two rounds of investigation aimed at
      // the audio format when the bug was in which fetch the caller used.
      expect(String((first.error as Error).message)).toContain("404");

      live = true; // condense finishes
      const meta = (await cache.get("ep", flaky as never)).meta;
      expect(meta).not.toBeNull();
      expect(meta!.index.entries).toHaveLength(95);
    },
  );

  it("shares one in-flight probe even when it is going to fail", async () => {
    // Retrying must not become a stampede: cards resolve together, so a whole
    // session's worth of them can ask at once.
    const cache = new EpisodeAudioCache();
    const bad = vi.fn(async () => {
      throw new Error("gone");
    });
    const results = await Promise.all([
      cache.get("ep", bad as never),
      cache.get("ep", bad as never),
      cache.get("ep", bad as never),
    ]);
    expect(results.map((r) => r.meta)).toEqual([null, null, null]);
    expect(bad).toHaveBeenCalledTimes(1);
  });
});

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

describe("ClipBytesCache", () => {
  const clip = (n: number) =>
    ({
      init: new Uint8Array([n]),
      fragments: new Uint8Array([n]),
      fragmentStartMs: n,
    }) as never;

  it("fetches one clip once, and shares an in-flight request", async () => {
    // The point of the whole thing: the prefetch for the card on screen and
    // the keypress that follows it must be ONE request. Racing them would put
    // two ~98 KB fetches on the slow link this exists to work around.
    const cache = new ClipBytesCache();
    const load = vi.fn(async () => clip(1));
    const key = ClipBytesCache.key("ep", 100, 200);
    const [a, b] = await Promise.all([
      cache.get(key, load),
      cache.get(key, load),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    await cache.get(key, load); // and afterwards it is simply warm
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keys on the BOUNDS, not just the episode", async () => {
    // Two lines from one episode are two different clips. Keying by episode
    // would serve the wrong sentence — silently, and plausibly.
    const cache = new ClipBytesCache();
    const first = vi.fn(async () => clip(1));
    const second = vi.fn(async () => clip(2));
    await cache.get(ClipBytesCache.key("ep", 100, 200), first);
    await cache.get(ClipBytesCache.key("ep", 300, 400), second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("holds only a few clips, evicting least-recently-used", async () => {
    // ~98 KB each; a session's worth would be megabytes held for a keypress
    // that mostly does not come.
    const cache = new ClipBytesCache();
    const load = vi.fn(async () => clip(0));
    for (let i = 0; i < 6; i++)
      await cache.get(ClipBytesCache.key("ep", i, i + 1), load);
    expect(load).toHaveBeenCalledTimes(6);
    // The newest four survive; the first two were evicted and re-fetch.
    await cache.get(ClipBytesCache.key("ep", 5, 6), load);
    expect(load).toHaveBeenCalledTimes(6);
    await cache.get(ClipBytesCache.key("ep", 0, 1), load);
    expect(load).toHaveBeenCalledTimes(7);
  });

  it(
    "re-reads recency on a hit, " + "so a replayed clip is not evicted",
    async () => {
      const cache = new ClipBytesCache();
      const load = vi.fn(async () => clip(0));
      for (let i = 0; i < 4; i++)
        await cache.get(ClipBytesCache.key("ep", i, i + 1), load);
      await cache.get(ClipBytesCache.key("ep", 0, 1), load); // touch the oldest
      // evicts key 1, not 0
      await cache.get(ClipBytesCache.key("ep", 9, 10), load);
      expect(load).toHaveBeenCalledTimes(5);
      await cache.get(ClipBytesCache.key("ep", 0, 1), load);
      expect(load).toHaveBeenCalledTimes(5); // still warm
    },
  );

  it("does not remember a failed fetch as 'no clip'", async () => {
    // Same rule as the index probe: a transient failure must not make the
    // line permanently spoken for the rest of the session.
    const cache = new ClipBytesCache();
    let live = false;
    const load = vi.fn(async () => {
      if (!live) throw new Error("offline");
      return clip(1);
    });
    const key = ClipBytesCache.key("ep", 100, 200);
    await expect(cache.get(key, load)).rejects.toThrow("offline");
    live = true;
    expect(await cache.get(key, load)).not.toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it(
    "hands the caller the load's own error, " +
      "so the failure reason survives the cache",
    async () => {
      // PR #84 review: the cache used to turn every failure into `null`, which
      // playLineClip reports as "clip not placeable" → `no_index`. A replaced
      // file and a dropped request are not facts about the file's format.
      const cache = new ClipBytesCache();
      const meta = (await readEpisodeAudioMeta(fetcherOver(fakeFile())))!;
      const reasonFor = async (error: unknown) => {
        const key = ClipBytesCache.key("ep", 60_000, 63_000);
        const cached = cache.get(key, async () => {
          throw error;
        });
        const played = playLineClip(
          meta,
          fetcherOver(fakeFile()),
          60_000,
          63_000,
          cached,
        );
        return clipFailureReason(
          await played.then(
            () => null,
            (e: unknown) => e,
          ),
        );
      };
      expect(await reasonFor(new StaleAudioMetaError())).toBe("stale_index");
      expect(await reasonFor(new TypeError("Failed to fetch"))).toBe(
        "transport",
      );
      expect(await reasonFor(new Error("episode audio 503"))).toBe(
        "http_error",
      );
    },
  );

  it(
    "a speculative warm-up that fails " +
      "leaves no unhandled rejection behind",
    async () => {
      // Node's hook (vitest runs here); the UI tsconfig carries no Node types.
      const process = (
        globalThis as unknown as {
          process: {
            on(e: string, f: () => void): void;
            off(e: string, f: () => void): void;
          };
        }
      ).process;
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      try {
        const cache = new ClipBytesCache();
        cache
          .get(ClipBytesCache.key("ep", 1, 2), async () => {
            throw new Error("offline");
          })
          .catch(() => {}); // what ReviewView's warm-up does
        await new Promise((r) => setTimeout(r, 0));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    },
  );

  it("a failure does not evict a retry that already replaced it", async () => {
    const cache = new ClipBytesCache();
    const key = ClipBytesCache.key("ep", 100, 200);
    let fail!: (e: Error) => void;
    const first = cache.get(
      key,
      () => new Promise((_, reject) => (fail = reject)),
    );
    // Something else evicted the in-flight entry (LRU) and a retry took its
    // key.
    for (let i = 0; i < 4; i++)
      await cache.get(ClipBytesCache.key("other", i, i + 1), async () =>
        clip(i),
      );
    const load = vi.fn(async () => clip(7));
    await cache.get(key, load);
    fail(new Error("late failure of the evicted request"));
    await expect(first).rejects.toThrow();
    await cache.get(key, load);
    // the retry's success is still cached
    expect(load).toHaveBeenCalledTimes(1);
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

describe("audio replaced under a warm index (PR #84 review)", () => {
  /** The same episode after the background migration inserted its `sidx`:
   *  220 bytes longer, init first, the index still at the end. */
  function migratedFile(extra = 220): Uint8Array {
    const f = new Uint8Array(REAL_FILE_SIZE + extra);
    f.set(REAL_INIT, 0);
    f.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], REAL_INIT.byteLength);
    f.set(REAL_MFRA, REAL_MFRA_OFFSET + extra);
    return f;
  }

  /** One file id whose bytes the test can swap, like the daemon's rename
   *  over the same path or the Drive pass updating the same file id. */
  function swappable(first: Uint8Array) {
    let file = first;
    const calls: Array<[number, number]> = [];
    const fetch: RangeFetcher = async (start, end) => {
      calls.push([start, end]);
      return {
        bytes: file.subarray(start, end + 1),
        totalSize: file.byteLength,
      };
    };
    return { fetch, calls, replace: (next: Uint8Array) => (file = next) };
  }

  it(
    "a clip fetched with the old index notices the new size, " +
      "re-probes once, and plays from the new file",
    async () => {
      const cache = new EpisodeAudioCache();
      const ep = swappable(fakeFile());
      expect(
        await loadClip(cache, "ep", ep.fetch, 60_000, 63_000),
      ).not.toBeNull(); // warm
      ep.replace(migratedFile());
      ep.calls.length = 0;
      const clip = await loadClip(cache, "ep", ep.fetch, 60_000, 63_000);
      expect(clip).not.toBeNull();
      // stale clip fetch → head + tail of the NEW file → the clip again
      expect(ep.calls).toHaveLength(4);
      expect(ep.calls[2][1]).toBe(REAL_FILE_SIZE + 220 - 1);
      expect((await cache.get("ep", ep.fetch)).meta!.totalSize).toBe(
        REAL_FILE_SIZE + 220,
      );
    },
  );

  it("an unchanged file costs one request per clip, as before", async () => {
    const cache = new EpisodeAudioCache();
    const ep = swappable(fakeFile());
    await loadClip(cache, "ep", ep.fetch, 60_000, 63_000);
    ep.calls.length = 0;
    await loadClip(cache, "ep", ep.fetch, 120_000, 123_000);
    expect(ep.calls).toHaveLength(1);
  });

  it(
    "fetchClip refuses to slice a file that " +
      "is not the one its index describes",
    async () => {
      const meta = (await readEpisodeAudioMeta(fetcherOver(fakeFile())))!;
      await expect(
        fetchClip(meta, fetcherOver(migratedFile()), 60_000, 63_000),
      ).rejects.toBeInstanceOf(StaleAudioMetaError);
    },
  );

  it(
    "a file still changing after the re-probe fails, " + "rather than looping",
    async () => {
      const cache = new EpisodeAudioCache();
      let size = REAL_FILE_SIZE;
      const fetch: RangeFetcher = async (start, end) => {
        const isClip = start > 0 && end < size - 1;
        if (isClip) size += 16; // rewritten again just before every clip read
        const file = migratedFile(size - REAL_FILE_SIZE);
        return {
          bytes: file.subarray(start, end + 1),
          totalSize: file.byteLength,
        };
      };
      await expect(
        loadClip(cache, "ep", fetch, 60_000, 63_000),
      ).rejects.toBeInstanceOf(StaleAudioMetaError);
      expect(clipFailureReason(new StaleAudioMetaError())).toBe("stale_index");
    },
  );
});
