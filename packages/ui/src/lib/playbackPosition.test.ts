import { describe, expect, it, vi } from "vitest";
import {
  decidedUpdatedAtMs,
  END_GUARD_MS,
  followsCloud,
  LATE_ANSWER_WINDOW_MS,
  MIN_RESUME_MS,
  newerPosition,
  openingPosition,
  parseStored,
  PlaybackPositions,
  nativeCheckpointMayStart,
  playbackCheckpointDue,
  playbackDisplayDurationMs,
  resolveResumePositionMs,
  type PositionStore,
  REMOTE_INTERVAL_MS,
  REMOTE_HOLD_MAX_MS,
  REMOTE_RETRY_MS,
  noticeMissingRoute,
  playbackKeyHash,
  type RemotePositions,
  resumePositionMs,
  type StoredPosition,
} from "./playbackPosition";

describe("playbackDisplayDurationMs", () => {
  it("never reports a total below the transcript or current playback clock", () => {
    expect(playbackDisplayDurationMs(1_409_000, 1_440_000, 1_434_000)).toBe(1_440_000);
  });

  it("prefers a longer native duration and ignores invalid candidates", () => {
    expect(playbackDisplayDurationMs(1_500_000, 1_440_000, Number.NaN, -1)).toBe(1_500_000);
  });
});

class MemoryStorage implements PositionStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
}

class FakeRemote implements RemotePositions {
  rows = new Map<string, StoredPosition>();
  puts: { key: string; row: StoredPosition; keepalive: boolean }[] = [];
  getDelayMs = 0;
  failGet = false;
  failPut = false;
  async get(key: string): Promise<StoredPosition | null> {
    if (this.getDelayMs)
      await new Promise((r) => setTimeout(r, this.getDelayMs));
    if (this.failGet) throw new Error("offline");
    return this.rows.get(key) ?? null;
  }
  async put(
    key: string,
    row: StoredPosition,
    opts: { keepalive: boolean },
  ): Promise<unknown> {
    this.puts.push({ key, row, keepalive: opts.keepalive });
    if (this.failPut) throw new Error("offline");
    this.rows.set(key, row);
    return row;
  }
}

/** A controllable clock. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("PlaybackPositions store (local)", () => {
  it(
    "round-trips a position over MIN_RESUME_MS, " +
      "with its duration and write time",
    () => {
      const store = new MemoryStorage();
      const c = clock();
      const positions = new PlaybackPositions(store, { now: c.now });
      positions.save("cap-1", 65_000, 600_000);
      expect(positions.loadLocal("cap-1")).toEqual({
        positionMs: 65_000,
        durationMs: 600_000,
        updatedAtMs: c.now(),
      });
      expect(store.has("savi.pos:cap-1")).toBe(true);
    },
  );

  it("rounds fractional ms", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 12_345.7);
    expect(positions.loadLocal("ep")?.positionMs).toBe(12_346);
  });

  it(
    "stores a sub-threshold position as 0 ('restarted'), " +
      "not as an absence",
    () => {
      const positions = new PlaybackPositions(new MemoryStorage());
      positions.save("ep", 90_000);
      positions.save("ep", MIN_RESUME_MS - 1); // scrubbed back to the start
      expect(positions.loadLocal("ep")?.positionMs).toBe(0);
    },
  );

  it("ignores a non-finite position", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 50_000);
    positions.save("ep", NaN);
    expect(positions.loadLocal("ep")?.positionMs).toBe(50_000);
  });

  it("finish writes the start-fresh tombstone", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 50_000);
    positions.finish("ep", 600_000);
    expect(positions.loadLocal("ep")?.positionMs).toBe(0);
  });

  it("loadLocal returns null when absent or corrupt", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    expect(positions.loadLocal("missing")).toBeNull();
    store.setItem("savi.pos:bad", "not-a-number");
    expect(positions.loadLocal("bad")).toBeNull();
    store.setItem("savi.pos:neg", "-5");
    expect(positions.loadLocal("neg")).toBeNull();
  });

  it(
    "reads a pre-0.76.4 bare-number " + "position under the legacy display id",
    () => {
      const store = new MemoryStorage();
      store.setItem("savi.pos:My Show/Ep 3", "65000");
      const positions = new PlaybackPositions(store);
      expect(positions.loadLocal("cap-9", "My Show/Ep 3")).toEqual({
        positionMs: 65_000,
        durationMs: null,
        updatedAtMs: 0,
      });
      // A position saved under the durable key takes over from the legacy one.
      positions.save("cap-9", 70_000);
      expect(positions.loadLocal("cap-9", "My Show/Ep 3")?.positionMs).toBe(
        70_000,
      );
    },
  );

  it("is a no-op (never throws) when storage is disabled", () => {
    const positions = new PlaybackPositions(null);
    expect(() => positions.save("ep", 50_000)).not.toThrow();
    expect(() => positions.finish("ep")).not.toThrow();
    expect(positions.loadLocal("ep")).toBeNull();
  });

  it("keeps episodes separate", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("a", 10_000);
    positions.save("b", 20_000);
    expect(positions.loadLocal("a")?.positionMs).toBe(10_000);
    expect(positions.loadLocal("b")?.positionMs).toBe(20_000);
  });

  it("uses an explicit stable account even if the ambient token changes", () => {
    const store = new MemoryStorage();
    let ambientAccount = "before-auth";
    const positions = new PlaybackPositions(store, () => ambientAccount);

    positions.save("ep", 12_000, "stable-account");
    ambientAccount = "after-auth";

    expect(positions.load("ep", "stable-account")).toBe(12_000);
    expect(positions.load("ep")).toBeNull();
  });
});

it("does not arm native checkpoints until the saved resume point was evaluated", () => {
  expect(nativeCheckpointMayStart(false, false, null, 4)).toBe(false);
  expect(nativeCheckpointMayStart(true, false, null, 4)).toBe(true);
  expect(nativeCheckpointMayStart(true, true, null, 4)).toBe(false);
  expect(nativeCheckpointMayStart(true, false, 60_000, 4)).toBe(false);
  expect(nativeCheckpointMayStart(true, false, null, 0)).toBe(false);
});

describe("resumePositionMs", () => {
  it("starts fresh when there's no saved position", () => {
    expect(resumePositionMs(null, 600_000)).toBe(0);
  });

  it("starts fresh for a sub-threshold saved position", () => {
    expect(resumePositionMs(MIN_RESUME_MS - 1, 600_000)).toBe(0);
  });

  it("resumes a mid-episode position", () => {
    expect(resumePositionMs(120_000, 600_000)).toBe(120_000);
  });

  it(
    "starts fresh when within END_GUARD_MS " +
      "of the end (counts as finished)",
    () => {
      expect(resumePositionMs(600_000 - END_GUARD_MS + 1, 600_000)).toBe(0);
      expect(resumePositionMs(600_000, 600_000)).toBe(0);
    },
  );

  it(
    "starts fresh when the saved spot is past a shrunken episode " +
      "(post-rebuild)",
    () => {
      // Saved 9 min into a 10 min episode, but a rebuild cut it to 5 min.
      expect(resumePositionMs(540_000, 300_000)).toBe(0);
    },
  );

  it("uses the saved position as-is when duration is unknown", () => {
    expect(resumePositionMs(120_000, NaN)).toBe(120_000);
    expect(resumePositionMs(120_000, 0)).toBe(120_000);
  });
});

describe("resolveResumePositionMs", () => {
  it("prefers the native checkpoint captured when a background sleep timer fired", () => {
    expect(resolveResumePositionMs(300_359, 42_000, 600_000)).toBe(300_359);
  });

  it("honors a native restart tombstone instead of reviving an older web checkpoint", () => {
    expect(resolveResumePositionMs(0, 42_000, 600_000)).toBe(0);
  });

  it("falls back to the web checkpoint before the native app has stored one", () => {
    expect(resolveResumePositionMs(null, 42_000, 600_000)).toBe(42_000);
  });
});

describe("playbackCheckpointDue", () => {
  it("does not burn the save interval before playback reaches a resumable position", () => {
    expect(playbackCheckpointDue(1_000, 10_000, 0)).toBe(false);
    expect(playbackCheckpointDue(MIN_RESUME_MS, 10_100, 0)).toBe(true);
  });

  it("throttles later resumable checkpoints", () => {
    expect(playbackCheckpointDue(8_000, 14_999, 10_000)).toBe(false);
    expect(playbackCheckpointDue(8_000, 15_001, 10_000)).toBe(true);
  });
});
