import { fetcherOver, fakeFile } from "./clipPlayback.testFixtures";
import { describe, expect, it, vi } from "vitest";
import {
  ClipBytesCache,
  EpisodeAudioCache,
  fetchClip,
  loadClip,
  playLineClip,
  readEpisodeAudioMeta,
  StaleAudioMetaError,
  type RangeFetcher,
} from "./clipPlayback";
import {
  REAL_FILE_SIZE,
  REAL_INIT,
  REAL_MFRA,
  REAL_MFRA_OFFSET,
} from "./__fixtures__/realFragmentedMp4";
import { clipFailureReason } from "../views/ReviewView";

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
