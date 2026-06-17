import { describe, expect, it } from "vitest";
import {
  END_GUARD_MS,
  MIN_RESUME_MS,
  PlaybackPositions,
  type PositionStore,
  resumePositionMs,
} from "./playbackPosition";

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
