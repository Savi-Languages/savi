import { describe, expect, it } from "vitest";
import {
  END_GUARD_MS,
  MIN_RESUME_MS,
  newerPosition,
  parseStored,
  PlaybackPositions,
  type PositionStore,
  REMOTE_INTERVAL_MS,
  type RemotePositions,
  resumePositionMs,
  type StoredPosition,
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

class FakeRemote implements RemotePositions {
  rows = new Map<string, StoredPosition>();
  puts: { key: string; row: StoredPosition; keepalive: boolean }[] = [];
  getDelayMs = 0;
  failGet = false;
  failPut = false;
  async get(key: string): Promise<StoredPosition | null> {
    if (this.getDelayMs) await new Promise((r) => setTimeout(r, this.getDelayMs));
    if (this.failGet) throw new Error("offline");
    return this.rows.get(key) ?? null;
  }
  async put(key: string, row: StoredPosition, opts: { keepalive: boolean }): Promise<unknown> {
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
  it("round-trips a position over MIN_RESUME_MS, with its duration and write time", () => {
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
  });

  it("rounds fractional ms", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 12_345.7);
    expect(positions.loadLocal("ep")?.positionMs).toBe(12_346);
  });

  it("stores a sub-threshold position as 0 ('restarted'), not as an absence", () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 90_000);
    positions.save("ep", MIN_RESUME_MS - 1); // scrubbed back to the start
    expect(positions.loadLocal("ep")?.positionMs).toBe(0);
  });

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

  it("reads a pre-0.76.4 bare-number position under the legacy display id", () => {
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
    expect(positions.loadLocal("cap-9", "My Show/Ep 3")?.positionMs).toBe(70_000);
  });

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

  it("survives a storage that throws", () => {
    const throwing: PositionStore = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    };
    const positions = new PlaybackPositions(throwing);
    expect(() => positions.save("ep", 50_000)).not.toThrow();
    expect(positions.loadLocal("ep")).toBeNull();
  });
});

describe("PlaybackPositions store (cloud)", () => {
  it("throttles cloud writes while playing, but always writes locally", () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: c.now });
    positions.save("ep", 10_000);
    c.advance(5000);
    positions.save("ep", 15_000);
    expect(remote.puts.map((p) => p.row.positionMs)).toEqual([10_000]);
    expect(positions.loadLocal("ep")?.positionMs).toBe(15_000);
    c.advance(REMOTE_INTERVAL_MS);
    positions.save("ep", 45_000);
    expect(remote.puts.map((p) => p.row.positionMs)).toEqual([10_000, 45_000]);
  });

  it("flush bypasses the throttle and forwards keepalive", () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: c.now });
    positions.save("ep", 10_000);
    c.advance(1000);
    positions.save("ep", 11_000, null, { flush: true, keepalive: true });
    expect(remote.puts.at(-1)).toMatchObject({ row: { positionMs: 11_000 }, keepalive: true });
  });

  it("throttles per episode", () => {
    const remote = new FakeRemote();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: clock().now });
    positions.save("a", 10_000);
    positions.save("b", 10_000);
    expect(remote.puts.map((p) => p.key)).toEqual(["a", "b"]);
  });

  it("finish always reaches the cloud", () => {
    const remote = new FakeRemote();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: clock().now });
    positions.save("ep", 10_000);
    positions.finish("ep");
    expect(remote.puts.at(-1)?.row.positionMs).toBe(0);
  });

  it("a failed cloud write is swallowed — the local copy stands", async () => {
    const remote = new FakeRemote();
    remote.failPut = true;
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: clock().now });
    expect(() => positions.save("ep", 10_000)).not.toThrow();
    await Promise.resolve();
    expect(positions.loadLocal("ep")?.positionMs).toBe(10_000);
  });

  it("resolve picks the cloud's position when it is newer (left off on another device)", async () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: c.now });
    positions.save("ep", 10_000);
    remote.rows.set("ep", { positionMs: 300_000, durationMs: 600_000, updatedAtMs: c.now() + 60_000 });
    expect((await positions.resolve("ep"))?.positionMs).toBe(300_000);
  });

  it("resolve keeps the local position when it is newer (cloud write never landed)", async () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: c.now });
    remote.rows.set("ep", { positionMs: 300_000, durationMs: null, updatedAtMs: c.now() - 60_000 });
    remote.failPut = true;
    positions.save("ep", 420_000);
    expect((await positions.resolve("ep"))?.positionMs).toBe(420_000);
  });

  it("a cloud finish tombstone beats an older local position", async () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: c.now });
    positions.save("ep", 420_000);
    remote.rows.set("ep", { positionMs: 0, durationMs: null, updatedAtMs: c.now() + 1 });
    expect((await positions.resolve("ep"))?.positionMs).toBe(0);
  });

  it("any timestamped cloud position supersedes a legacy local one", async () => {
    const store = new MemoryStorage();
    store.setItem("savi.pos:Show/Ep", "500000");
    const remote = new FakeRemote();
    remote.rows.set("cap", { positionMs: 20_000, durationMs: null, updatedAtMs: 1 });
    const positions = new PlaybackPositions(store, { remote });
    expect((await positions.resolve("cap", "Show/Ep"))?.positionMs).toBe(20_000);
  });

  it("resolve falls back to local when the cloud fails", async () => {
    const remote = new FakeRemote();
    remote.failGet = true;
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: clock().now });
    positions.save("ep", 33_000);
    expect((await positions.resolve("ep"))?.positionMs).toBe(33_000);
  });

  it("resolve does not wait on a slow cloud past the timeout", async () => {
    const remote = new FakeRemote();
    remote.getDelayMs = 200;
    remote.rows.set("ep", { positionMs: 99_000, durationMs: null, updatedAtMs: Number.MAX_SAFE_INTEGER });
    const positions = new PlaybackPositions(new MemoryStorage(), { remote, now: clock().now });
    positions.save("ep", 33_000);
    const t0 = Date.now();
    expect((await positions.resolve("ep", undefined, 20))?.positionMs).toBe(33_000);
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it("resolve without a remote is the local copy", async () => {
    const positions = new PlaybackPositions(new MemoryStorage());
    positions.save("ep", 33_000);
    expect((await positions.resolve("ep"))?.positionMs).toBe(33_000);
  });
});

describe("parseStored / newerPosition", () => {
  it("parses the JSON row and the legacy bare number", () => {
    expect(parseStored('{"positionMs":5,"durationMs":null,"updatedAtMs":9}')).toEqual({
      positionMs: 5,
      durationMs: null,
      updatedAtMs: 9,
    });
    expect(parseStored("1234")).toEqual({ positionMs: 1234, durationMs: null, updatedAtMs: 0 });
    expect(parseStored(null)).toBeNull();
    expect(parseStored("")).toBeNull();
    expect(parseStored('{"positionMs":5}')).toBeNull();
  });

  it("newerPosition prefers the later write, ties to the first (local)", () => {
    const a: StoredPosition = { positionMs: 1, durationMs: null, updatedAtMs: 10 };
    const b: StoredPosition = { positionMs: 2, durationMs: null, updatedAtMs: 20 };
    expect(newerPosition(a, b)).toBe(b);
    expect(newerPosition(b, a)).toBe(b);
    expect(newerPosition(a, { ...b, updatedAtMs: 10 })).toBe(a);
    expect(newerPosition(null, a)).toBe(a);
    expect(newerPosition(a, null)).toBe(a);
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
