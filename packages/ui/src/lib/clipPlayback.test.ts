import { describe, expect, it, vi } from "vitest";
import {
  EpisodeAudioCache,
  fetchClip,
  playClip,
  readEpisodeAudioMeta,
  type RangeFetcher,
} from "./clipPlayback";
import { REAL_FILE_SIZE, REAL_INIT, REAL_MFRA, REAL_MFRA_OFFSET } from "./__fixtures__/realFragmentedMp4";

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

function fetcherOver(file: Uint8Array): RangeFetcher & { calls: Array<[number, number]> } {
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

  it("returns null for a plain (unfragmented) MP4 instead of guessing", async () => {
    // An un-migrated Drive file. The caller must fall back, not fetch garbage.
    const plain = new Uint8Array(REAL_FILE_SIZE);
    plain.set(REAL_INIT, 0);
    expect(await readEpisodeAudioMeta(fetcherOver(plain))).toBeNull();
  });

  it("returns null when the index is missing", async () => {
    // Fragmented but written with skip_trailer: no random-access index, so
    // cheap seeking is impossible and the caller should use another path.
    const f = fakeFile();
    f.fill(0, REAL_MFRA_OFFSET);
    expect(await readEpisodeAudioMeta(fetcherOver(f))).toBeNull();
  });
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
  it("probes each episode once, including failures", async () => {
    const cache = new EpisodeAudioCache();
    const good = vi.fn(fetcherOver(fakeFile()));
    await Promise.all([
      cache.get("ep1", good as never),
      cache.get("ep1", good as never),
      cache.get("ep1", good as never),
    ]);
    // Two calls for ONE probe (head + tail), not six for three.
    expect(good).toHaveBeenCalledTimes(2);

    // A failing episode must not be re-probed once per card either.
    const bad = vi.fn(async () => {
      throw new Error("gone");
    });
    const results = await Promise.all([cache.get("ep2", bad as never), cache.get("ep2", bad as never)]);
    expect(results).toEqual([null, null]);
    expect(bad).toHaveBeenCalledTimes(1);
  });
});

describe("playClip rebases the clip to time zero", () => {
  /** A SourceBuffer/MediaSource pair thin enough to observe what playClip does
   *  to the timeline. jsdom has no MSE, so the contract is asserted here. */
  function fakeMse() {
    const appended: Uint8Array[] = [];
    const sb = {
      timestampOffset: 0,
      appendBuffer(chunk: Uint8Array) {
        appended.push(chunk);
        queueMicrotask(() => sb.dispatch("updateend"));
      },
      listeners: {} as Record<string, Array<() => void>>,
      addEventListener(n: string, f: () => void) {
        (sb.listeners[n] ??= []).push(f);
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
      addEventListener(_n: string, f: () => void) {
        queueMicrotask(f); // sourceopen
      },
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
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLAudioElement;

    await playClip(
      { init: new Uint8Array([1]), fragments: new Uint8Array([2]), fragmentStartMs: 90_883 },
      90_920,
      92_260,
      audio,
    );

    // The whole fix: the appended media is moved back to the origin...
    expect(sb.timestampOffset).toBeCloseTo(-90.883, 3);
    // ...so the seek is a fraction of a second in, not 91 seconds in.
    expect(audio.currentTime).toBeCloseTo(0.037, 3);
    expect(appended).toHaveLength(2); // init, then the fragments
    g.MediaSource = prevMs;
    g.URL = prevUrl;
  });
});
