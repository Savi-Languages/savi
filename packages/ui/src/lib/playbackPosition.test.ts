import { describe, expect, it } from "vitest";
import {
  END_GUARD_MS,
  MIN_RESUME_MS,
  PlaybackPositions,
  nativeCheckpointMayStart,
  playbackCheckpointDue,
  playbackDisplayDurationMs,
  resolveResumePositionMs,
  type PositionStore,
  resumePositionMs,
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

describe("PlaybackPositions store", () => {
  it("round-trips a position over MIN_RESUME_MS", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    positions.save("My Show/Ep", 65_000);
    expect(positions.load("My Show/Ep")).toBe(65_000);
    // Rounded to a whole ms and namespaced per episode.
    expect(store.has("savi.pos:My Show/Ep")).toBe(true);
  });

  it("rounds fractional ms", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 12_345.7);
    expect(positions.load("ep")).toBe(12_346);
  });

  it("treats a sub-threshold position as 'restarted' and clears it", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    positions.save("ep", 90_000);
    positions.save("ep", MIN_RESUME_MS - 1); // scrubbed back to the start
    expect(positions.load("ep")).toBeNull();
    expect(store.has("savi.pos:ep")).toBe(false);
  });

  it("load returns null when absent or non-numeric", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    expect(positions.load("missing")).toBeNull();
    store.setItem("savi.pos:bad", "not-a-number");
    expect(positions.load("bad")).toBeNull();
  });

  it("clear removes the stored position", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 50_000);
    positions.clear("ep");
    expect(positions.load("ep")).toBeNull();
  });

  it("is a no-op (never throws) when storage is disabled", () => {
    const positions = new PlaybackPositions(null);
    expect(() => positions.save("ep", 50_000)).not.toThrow();
    expect(positions.load("ep")).toBeNull();
    expect(() => positions.clear("ep")).not.toThrow();
  });

  it("keeps episodes separate", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("a", 10_000);
    positions.save("b", 20_000);
    expect(positions.load("a")).toBe(10_000);
    expect(positions.load("b")).toBe(20_000);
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

  it("starts fresh when within END_GUARD_MS of the end (counts as finished)", () => {
    expect(resumePositionMs(600_000 - END_GUARD_MS + 1, 600_000)).toBe(0);
    expect(resumePositionMs(600_000, 600_000)).toBe(0);
  });

  it("starts fresh when the saved spot is past a shrunken episode (post-rebuild)", () => {
    // Saved 9 min into a 10 min episode, but a rebuild cut it to 5 min.
    expect(resumePositionMs(540_000, 300_000)).toBe(0);
  });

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

describe("legacy position recovery", () => {
  it("requires an explicit claim and moves a resume point only to the selected account", () => {
    const store = new MemoryStorage();
    store.setItem("savi.pos:show/episode", "65000");
    let owner: string | null = "alice";
    const positions = new PlaybackPositions(store, () => owner);
    expect(positions.load("show/episode")).toBeNull();
    expect(positions.legacyPosition("show/episode")).toBe(65000);
    expect(positions.recoverLegacy("show/episode", "alice")).toBe(65000);
    expect(positions.load("show/episode")).toBe(65000);
    owner = "bob";
    expect(positions.load("show/episode")).toBeNull();
    expect(positions.legacyPosition("show/episode")).toBeNull();
  });
  it("preserves legacy data on account change or failed storage and honors an explicit restore after autosave", () => {
    const store = new MemoryStorage();
    store.setItem("savi.pos:ep", "65000");
    const positions = new PlaybackPositions(store, () => "bob");
    expect(() => positions.recoverLegacy("ep", "alice")).toThrow(/account/i);
    positions.save("ep", 120000);
    expect(positions.recoverLegacy("ep", "bob")).toBe(65000);
    expect(positions.load("ep")).toBe(65000);
    store.setItem("savi.pos:ep", "65000");
    const failing = new PlaybackPositions({ ...store, getItem: store.getItem.bind(store), removeItem: store.removeItem.bind(store), setItem: () => { throw Error("full"); } }, () => "alice");
    expect(() => failing.recoverLegacy("ep", "alice")).toThrow("full");
    expect(store.getItem("savi.pos:ep")).toBe("65000");
  });
});
