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
  it(
    "never reports a total below the " + "transcript or current playback clock",
    () => {
      expect(playbackDisplayDurationMs(1_409_000, 1_440_000, 1_434_000)).toBe(
        1_440_000,
      );
    },
  );

  it("prefers a longer native duration and ignores invalid candidates", () => {
    expect(
      playbackDisplayDurationMs(1_500_000, 1_440_000, Number.NaN, -1),
    ).toBe(1_500_000);
  });
});

class MemoryStorage implements PositionStore {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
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

/** Deterministic stand-in for SHA-256, so fakes can be keyed readably. */
const fakeHash = async (k: string) => `h(${k})`;
const flushPromises = () => new Promise((r) => setTimeout(r, 0));

function cloudStore(remote: FakeRemote, c = clock()) {
  return new PlaybackPositions(new MemoryStorage(), {
    remote,
    now: c.now,
    hash: fakeHash,
  });
}

describe("PlaybackPositions store (cloud)", () => {
  it("retries only this account's last saves on restart", async () => {
    const store = new MemoryStorage(),
      remote = new FakeRemote(),
      c = clock();
    const options = { remote, hash: fakeHash, now: c.now };
    const phone = new PlaybackPositions(store, options);
    phone.setUser("alice");
    remote.failPut = true;
    phone.save("a", 12_000);
    c.advance(500);
    phone.save("a", 19_000); // final update before a crash, inside throttle
    phone.finish("b");
    phone.save("start", 1);
    phone.save("draft", 38_000, null, {
      provisional: { anchorMs: 37_000, baseUpdatedAtMs: 1 },
    });
    phone.save("private", 24_000, null, { localOnly: true });
    await flushPromises();
    expect(phone.pendingCount()).toBe(2);
    const resumed = new PlaybackPositions(store, options);
    remote.failPut = false;
    resumed.setUser("bob");
    await resumed.retryPending();
    expect(remote.rows.size).toBe(0);
    resumed.setUser("alice");
    c.advance(100_000);
    remote.puts = [];
    await Promise.all([resumed.retryPending(), resumed.retryPending()]);
    expect(remote.puts).toHaveLength(2);
    expect(remote.rows.get("h(a)")).toMatchObject({
      positionMs: 19_000,
      updatedAtMs: 1_000_500,
    });
    expect(remote.rows.get("h(b)")?.positionMs).toBe(0);
    expect(resumed.pendingCount()).toBe(0);
  });

  it("does not send a delayed hash under the next login", async () => {
    const remote = new FakeRemote();
    const phone = cloudStore(remote);
    phone.setUser("alice");
    phone.save("episode", 22_000);
    const pending = phone.readRemote("other");
    phone.setUser("bob");
    expect(await pending).toBeUndefined();
    expect(remote.puts).toHaveLength(0);
    phone.setUser("alice");
    await phone.retryPending();
    expect(remote.puts).toHaveLength(1);
  });

  it("keeps a newer server winner for the next offline open", async () => {
    const remote = new FakeRemote();
    const phone = cloudStore(remote);
    phone.setUser("alice");
    const winner = {
      positionMs: 35_000,
      durationMs: null,
      updatedAtMs: 2_000_000,
    };
    vi.spyOn(remote, "put")
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(winner);
    phone.save("episode", 12_000);
    await flushPromises();
    await phone.retryPending();
    expect(phone.loadLocal("episode")).toEqual(winner);
    expect(phone.pendingCount()).toBe(0);
  });

  it("a late acknowledgement cannot clear a newer save", async () => {
    const remote = new FakeRemote(),
      c = clock();
    const phone = cloudStore(remote, c);
    phone.setUser("alice");
    let release!: () => void;
    vi.spyOn(remote, "put").mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    phone.save("a", 15_000);
    await flushPromises();
    c.advance(500);
    phone.save("a", 27_000);
    release();
    await flushPromises();
    expect(phone.pendingCount()).toBe(1);
    await phone.retryPending();
    expect(remote.rows.get("h(a)")?.positionMs).toBe(27_000);
    expect(phone.pendingCount()).toBe(0);
  });

  it("never sends the episode identity — only its hash", async () => {
    const remote = new FakeRemote();
    const positions = cloudStore(remote);
    positions.save("ingest:Show/Ep 1", 10_000);
    await flushPromises();
    expect(remote.puts.map((p) => p.key)).toEqual(["h(ingest:Show/Ep 1)"]);
  });

  it("playbackKeyHash is SHA-256 hex", async () => {
    expect(await playbackKeyHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it(
    "throttles cloud writes while playing, " + "but always writes locally",
    async () => {
      const remote = new FakeRemote();
      const c = clock();
      const positions = cloudStore(remote, c);
      positions.save("ep", 10_000);
      c.advance(5000);
      positions.save("ep", 15_000);
      await flushPromises();
      expect(remote.puts.map((p) => p.row.positionMs)).toEqual([10_000]);
      expect(positions.loadLocal("ep")?.positionMs).toBe(15_000);
      c.advance(REMOTE_INTERVAL_MS);
      positions.save("ep", 45_000);
      await flushPromises();
      expect(remote.puts.map((p) => p.row.positionMs)).toEqual([
        10_000, 45_000,
      ]);
    },
  );

  it("flush bypasses the throttle and forwards keepalive", async () => {
    const remote = new FakeRemote();
    const c = clock();
    const positions = cloudStore(remote, c);
    positions.save("ep", 10_000);
    c.advance(1000);
    positions.save("ep", 11_000, null, { flush: true, keepalive: true });
    await flushPromises();
    expect(remote.puts.at(-1)).toMatchObject({
      row: { positionMs: 11_000 },
      keepalive: true,
    });
  });

  it(
    "once the key is hashed, " +
      "a flush goes out SYNCHRONOUSLY (a frozen page runs no more tasks)",
    async () => {
      const remote = new FakeRemote();
      const positions = cloudStore(remote);
      await positions.readRemote("ep"); // hashes and caches the key
      positions.save("ep", 20_000, null, { flush: true, keepalive: true });
      expect(remote.puts).toHaveLength(1); // no await in between
    },
  );

  it("throttles per episode", async () => {
    const remote = new FakeRemote();
    const positions = cloudStore(remote);
    positions.save("a", 10_000);
    positions.save("b", 10_000);
    await flushPromises();
    expect(remote.puts.map((p) => p.key)).toEqual(["h(a)", "h(b)"]);
  });

  it("finish always reaches the cloud", async () => {
    const remote = new FakeRemote();
    const positions = cloudStore(remote);
    positions.save("ep", 10_000);
    positions.finish("ep");
    await flushPromises();
    expect(remote.puts.at(-1)?.row.positionMs).toBe(0);
  });

  it("a failed cloud write is swallowed — the local copy stands", async () => {
    const remote = new FakeRemote();
    remote.failPut = true;
    const positions = cloudStore(remote);
    expect(() => positions.save("ep", 10_000)).not.toThrow();
    await flushPromises();
    expect(positions.loadLocal("ep")?.positionMs).toBe(10_000);
  });

  it(
    "readRemote answers the row, null for nothing stored, " +
      "undefined when the cloud can't say",
    async () => {
      const remote = new FakeRemote();
      const positions = cloudStore(remote);
      expect(await positions.readRemote("ep")).toBeNull();
      remote.rows.set("h(ep)", {
        positionMs: 300_000,
        durationMs: 600_000,
        updatedAtMs: 5,
      });
      expect(await positions.readRemote("ep")).toEqual({
        positionMs: 300_000,
        durationMs: 600_000,
        updatedAtMs: 5,
      });
      remote.failGet = true;
      expect(await positions.readRemote("ep")).toBeUndefined();
      expect(
        await new PlaybackPositions(new MemoryStorage()).readRemote("ep"),
      ).toBeUndefined();
      const noCrypto = new PlaybackPositions(new MemoryStorage(), {
        remote: new FakeRemote(),
        hash: async () => null,
      });
      expect(await noCrypto.readRemote("ep")).toBeUndefined();
    },
  );

  it(
    "holds cloud writes until the read settles, " +
      "then sends only the newest",
    async () => {
      // A cold-start-slow GET must not be raced by our own stale write: the
      // read would come back with it and the other device's newer position
      // would never be seen.
      const remote = new FakeRemote();
      remote.getDelayMs = 50;
      remote.rows.set("h(ep)", {
        positionMs: 900_000,
        durationMs: null,
        updatedAtMs: 1,
      });
      const c = clock();
      const positions = cloudStore(remote, c);
      const read = positions.readRemote("ep");
      positions.save("ep", 10_000, null, { flush: true });
      c.advance(1000);
      positions.save("ep", 12_000, null, { flush: true });
      await flushPromises();
      expect(remote.puts).toEqual([]);
      // the read saw the cloud, not us
      expect((await read)?.positionMs).toBe(900_000);
      await flushPromises();
      expect(remote.puts.map((p) => p.row.positionMs)).toEqual([12_000]);
    },
  );

  it("a slow cloud answer is delivered, not dropped", async () => {
    const remote = new FakeRemote();
    remote.getDelayMs = 80;
    remote.rows.set("h(ep)", {
      positionMs: 99_000,
      durationMs: null,
      updatedAtMs: 7,
    });
    const positions = cloudStore(remote);
    expect((await positions.readRemote("ep"))?.positionMs).toBe(99_000);
  });

  it("a read that fails still releases held writes", async () => {
    const remote = new FakeRemote();
    remote.failGet = true;
    const positions = cloudStore(remote);
    const read = positions.readRemote("ep");
    positions.save("ep", 10_000, null, { flush: true });
    await read;
    await flushPromises();
    expect(remote.puts.map((p) => p.row.positionMs)).toEqual([10_000]);
  });
});

describe("PlaybackPositions store (review fixes)", () => {
  it(
    "keeps a near-zero position on this device " +
      "— it never wipes the other device's spot",
    async () => {
      // First open on a second device, quick Play at 0:00: that 0 must not
      // reach the cloud as "start fresh" with a new clock.
      const remote = new FakeRemote();
      const positions = cloudStore(remote);
      positions.save("ep", 1_200, null, { flush: true });
      await flushPromises();
      expect(remote.puts).toEqual([]);
      // locally: restarted
      expect(positions.loadLocal("ep")?.positionMs).toBe(0);
      // Finishing is the one way to tell every device to start over.
      positions.finish("ep");
      await flushPromises();
      expect(remote.puts.map((p) => p.row.positionMs)).toEqual([0]);
    },
  );

  it(
    "a keepalive write skips the read hold " +
      "— a discarded page can't wait for it",
    async () => {
      const remote = new FakeRemote();
      remote.getDelayMs = 1_000; // a cold-start read still in flight
      const positions = cloudStore(remote);
      await positions.readRemote("other"); // warm the hash cache path
      void positions.readRemote("ep");
      await flushPromises();
      positions.save("ep", 10_000, null, { flush: true }); // held
      // pagehide / freeze
      positions.save("ep", 12_000, null, { flush: true, keepalive: true });
      await flushPromises();
      expect(remote.puts.map((p) => [p.row.positionMs, p.keepalive])).toEqual([
        [12_000, true],
      ]);
    },
  );

  it(
    "stamps a late flush with when the position was OBSERVED, " +
      "never later than now",
    async () => {
      const remote = new FakeRemote();
      const c = clock();
      const positions = cloudStore(remote, c);
      positions.save("ep", 30_000, null, {
        flush: true,
        observedAtMs: c.now() - 600_000,
      });
      await flushPromises();
      expect(remote.puts[0].row.updatedAtMs).toBe(c.now() - 600_000);
      positions.save("ep", 31_000, null, {
        flush: true,
        observedAtMs: c.now() + 5_000,
      });
      expect(positions.loadLocal("ep")?.updatedAtMs).toBe(c.now());
    },
  );
});

describe("parseStored / newerPosition", () => {
  it("parses the JSON row and the legacy bare number", () => {
    expect(
      parseStored('{"positionMs":5,"durationMs":null,"updatedAtMs":9}'),
    ).toEqual({
      positionMs: 5,
      durationMs: null,
      updatedAtMs: 9,
    });
    expect(parseStored("1234")).toEqual({
      positionMs: 1234,
      durationMs: null,
      updatedAtMs: 0,
    });
    expect(parseStored(null)).toBeNull();
    expect(parseStored("")).toBeNull();
    expect(parseStored('{"positionMs":5}')).toBeNull();
  });

  it("newerPosition prefers the later write, ties to the first (local)", () => {
    const a: StoredPosition = {
      positionMs: 1,
      durationMs: null,
      updatedAtMs: 10,
    };
    const b: StoredPosition = {
      positionMs: 2,
      durationMs: null,
      updatedAtMs: 20,
    };
    expect(newerPosition(a, b)).toBe(b);
    expect(newerPosition(b, a)).toBe(b);
    expect(newerPosition(a, { ...b, updatedAtMs: 10 })).toBe(a);
    expect(newerPosition(null, a)).toBe(a);
    expect(newerPosition(a, null)).toBe(a);
  });
});

describe("provisional rows (saved while a cloud answer was undecided)", () => {
  const row = (positionMs: number, updatedAtMs: number): StoredPosition => ({
    positionMs,
    durationMs: null,
    updatedAtMs,
  });

  it(
    "stay on the device, " + "and round-trip through storage with their marker",
    async () => {
      const remote = new FakeRemote();
      const positions = cloudStore(remote);
      positions.save("ep", 5_000, null, {
        flush: true,
        keepalive: true,
        provisional: { anchorMs: 0, baseUpdatedAtMs: 0 },
      });
      await flushPromises();
      expect(remote.puts).toEqual([]);
      expect(positions.loadLocal("ep")).toMatchObject({
        positionMs: 5_000,
        provisional: { anchorMs: 0, baseUpdatedAtMs: 0 },
      });
    },
  );

  it("never put the marker on the wire once decided", async () => {
    const remote = new FakeRemote();
    const positions = cloudStore(remote);
    positions.save("ep", 50_000, null, { flush: true });
    await flushPromises();
    expect(Object.keys(remote.puts[0].row).sort()).toEqual([
      "durationMs",
      "positionMs",
      "updatedAtMs",
    ]);
  });

  it(
    "decidedUpdatedAtMs: the base for a provisional row, " +
      "its own clock otherwise, 0 for none",
    () => {
      expect(decidedUpdatedAtMs(null)).toBe(0);
      expect(decidedUpdatedAtMs(row(1, 500))).toBe(500);
      expect(
        decidedUpdatedAtMs({
          ...row(1, 900),
          provisional: { anchorMs: 0, baseUpdatedAtMs: 300 },
        }),
      ).toBe(300);
    },
  );

  it(
    "followsCloud: newer than the base AND " +
      "still within the window of the anchor",
    () => {
      const cloud = row(600_000, 1_000);
      expect(followsCloud(cloud, 999, 5_000, 0)).toBe(true);
      // not newer (ties stay local)
      expect(followsCloud(cloud, 1_000, 5_000, 0)).toBe(false);
      expect(followsCloud(cloud, 999, LATE_ANSWER_WINDOW_MS + 1, 0)).toBe(
        false,
      ); // listened on
      // anchor shifted by a skip
      expect(followsCloud(cloud, 999, 46_000, 45_000)).toBe(true);
      expect(followsCloud(null, 0, 0, 0)).toBe(false);
      expect(followsCloud(undefined, 0, 0, 0)).toBe(false);
    },
  );

  it(
    "openingPosition: a provisional row gets its " +
      "decision instead of winning on its fresh clock",
    () => {
      const cloud = row(600_000, 1_000);
      const quickPlay = {
        ...row(5_000, 2_000),
        provisional: { anchorMs: 0, baseUpdatedAtMs: 0 },
      };
      expect(openingPosition(quickPlay, cloud)).toBe(cloud);
      const listenedOn = {
        ...row(60_000, 2_000),
        provisional: { anchorMs: 0, baseUpdatedAtMs: 0 },
      };
      expect(openingPosition(listenedOn, cloud)).toBe(listenedOn);
      const olderCloud = {
        ...row(5_000, 2_000),
        provisional: { anchorMs: 0, baseUpdatedAtMs: 1_500 },
      };
      expect(openingPosition(olderCloud, cloud)).toBe(olderCloud);
      // A decided row is ranked by its clock, exactly as before.
      expect(openingPosition(row(5_000, 2_000), cloud)).toEqual(
        row(5_000, 2_000),
      );
      expect(openingPosition(quickPlay, null)).toBe(quickPlay);
    },
  );
});

it(
  "does not arm native checkpoints until the saved resume point was " +
    "evaluated",
  () => {
    expect(nativeCheckpointMayStart(false, false, null, 4)).toBe(false);
    expect(nativeCheckpointMayStart(true, false, null, 4)).toBe(true);
    expect(nativeCheckpointMayStart(true, true, null, 4)).toBe(false);
    expect(nativeCheckpointMayStart(true, false, 60_000, 4)).toBe(false);
    expect(nativeCheckpointMayStart(true, false, null, 0)).toBe(false);
  },
);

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

describe("noticeMissingRoute", () => {
  const err = (status: number) =>
    Object.assign(new Error(`HTTP ${status}`), { status });

  it(
    "reports a missing endpoint once, " +
      "and still fails the call so the local copy is used",
    async () => {
      const onMissing = vi.fn();
      const remote = noticeMissingRoute(
        {
          get: async () => Promise.reject(err(404)),
          put: async () => Promise.reject(err(404)),
        },
        onMissing,
      );
      await expect(remote.get("h")).rejects.toMatchObject({ status: 404 });
      await expect(
        remote.put(
          "h",
          { positionMs: 1, durationMs: null, updatedAtMs: 1 },
          { keepalive: false },
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(onMissing).toHaveBeenCalledTimes(1);
      // And the store treats it as "the cloud couldn't say".
      const positions = new PlaybackPositions(new MemoryStorage(), {
        remote,
        hash: async (k) => k,
      });
      expect(await positions.readRemote("ep")).toBeUndefined();
    },
  );

  it(
    "stops calling the route for the " + "rest of the session after a 404",
    async () => {
      // A cloud without the route would otherwise get a 404 on every episode
      // open and every 30 s while playing — log noise, nothing for anyone.
      const calls = { get: 0, put: 0 };
      const remote = noticeMissingRoute(
        {
          get: async () => (calls.get++, Promise.reject(err(404))),
          put: async () => (calls.put++, Promise.reject(err(404))),
        },
        () => {},
      );
      await expect(remote.get("h")).rejects.toMatchObject({ status: 404 });
      await expect(remote.get("h")).rejects.toMatchObject({ status: 404 });
      await expect(
        remote.put(
          "h",
          { positionMs: 1, durationMs: null, updatedAtMs: 1 },
          { keepalive: true },
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(calls).toEqual({ get: 1, put: 0 });
    },
  );

  it(
    "stays quiet for other failures (offline, " +
      "signed out, 5xx) and for success",
    async () => {
      const onMissing = vi.fn();
      for (const status of [0, 401, 500]) {
        const remote = noticeMissingRoute(
          {
            get: async () => Promise.reject(err(status)),
            put: async () => null,
          },
          onMissing,
        );
        await expect(remote.get("h")).rejects.toBeTruthy();
      }
      const ok = noticeMissingRoute(
        { get: async () => null, put: async () => null },
        onMissing,
      );
      expect(await ok.get("h")).toBeNull();
      expect(onMissing).not.toHaveBeenCalled();
    },
  );
});

describe("local rows belong to the signed-in account (PR #84 review)", () => {
  const row = (positionMs: number, updatedAtMs: number) =>
    JSON.stringify({ positionMs, durationMs: null, updatedAtMs });

  it("one account never reads another's row", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    positions.setUser("user-a");
    positions.save("cap-1", 600_000);
    expect(positions.loadLocal("cap-1")?.positionMs).toBe(600_000);
    positions.setUser("user-b");
    expect(positions.loadLocal("cap-1")).toBeNull();
    positions.setUser("user-a");
    expect(positions.loadLocal("cap-1")?.positionMs).toBe(600_000);
  });

  it(
    "an unscoped (pre-0.76.12) row is claimed ONCE, " +
      "by the confirming account, with no write time",
    () => {
      const store = new MemoryStorage();
      store.setItem("savi.pos:cap-1", row(600_000, 1_700_000_000_000));
      const positions = new PlaybackPositions(store);
      positions.setUser("user-a");
      expect(positions.loadLocal("cap-1")).toBeNull();
      expect(store.has("savi.pos:cap-1")).toBe(true);
      expect(positions.recoverLegacy("cap-1", "user-a")).toBe(600_000);
      expect(positions.loadLocal("cap-1")).toEqual({
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: 0,
      });
      expect(store.has("savi.pos:cap-1")).toBe(false);
      expect(
        newerPosition(positions.loadLocal("cap-1"), {
          positionMs: 120_000,
          durationMs: null,
          updatedAtMs: 1,
        })?.positionMs,
      ).toBe(120_000);
      // Moved: the next account on this device never sees it.
      positions.setUser("user-b");
      expect(positions.loadLocal("cap-1")).toBeNull();
    },
  );

  it(
    "claims the pre-0.76.4 display-id row too, " +
      "and clears both legacy keys",
    () => {
      const store = new MemoryStorage();
      store.setItem("savi.pos:Show/Ep 1", "90000");
      const positions = new PlaybackPositions(store);
      positions.setUser("user-a");
      expect(positions.loadLocal("cap-1", "Show/Ep 1")).toBeNull();
      positions.recoverLegacy("cap-1", "user-a", "Show/Ep 1");
      expect(positions.loadLocal("cap-1", "Show/Ep 1")?.positionMs).toBe(
        90_000,
      );
      expect(store.has("savi.pos:Show/Ep 1")).toBe(false);
      positions.setUser("user-b");
      expect(positions.loadLocal("cap-1", "Show/Ep 1")).toBeNull();
    },
  );

  it("with no account set, rows stay unscoped exactly as before", () => {
    const store = new MemoryStorage();
    const positions = new PlaybackPositions(store);
    positions.save("cap-1", 600_000);
    expect(store.has("savi.pos:cap-1")).toBe(true);
    expect(positions.loadLocal("cap-1")?.positionMs).toBe(600_000);
  });
});

describe("readUntilAnswered (PR #84 review)", () => {
  it(
    "keeps asking after a failed read, " +
      "and only an actual answer is delivered",
    async () => {
      vi.useFakeTimers();
      try {
        const remote = new FakeRemote();
        remote.failGet = true;
        remote.rows.set("h(ep)", {
          positionMs: 600_000,
          durationMs: null,
          updatedAtMs: 5,
        });
        const positions = cloudStore(remote);
        const answers: unknown[] = [];
        positions.readUntilAnswered("ep", (r) => answers.push(r));
        await vi.advanceTimersByTimeAsync(
          REMOTE_RETRY_MS[0] + REMOTE_RETRY_MS[1],
        );
        expect(answers).toEqual([]); // "couldn't say" is never handed over
        remote.failGet = false;
        await vi.advanceTimersByTimeAsync(REMOTE_RETRY_MS[2]);
        expect(answers).toEqual([
          { positionMs: 600_000, durationMs: null, updatedAtMs: 5 },
        ]);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(answers).toHaveLength(1); // once
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it(
    "asks again when a read hangs, " +
      "and still takes the hung read's late answer",
    async () => {
      vi.useFakeTimers();
      try {
        let answerFirst!: (r: StoredPosition | null) => void;
        let calls = 0;
        const remote: RemotePositions = {
          get: () => {
            calls++;
            return calls === 1
              ? new Promise((r) => (answerFirst = r))
              : new Promise(() => {});
          },
          put: async () => null,
        };
        const positions = new PlaybackPositions(new MemoryStorage(), {
          remote,
          hash: fakeHash,
        });
        const answers: unknown[] = [];
        positions.readUntilAnswered("ep", (r) => answers.push(r));
        await vi.advanceTimersByTimeAsync(
          REMOTE_HOLD_MAX_MS + REMOTE_RETRY_MS[0],
        );
        expect(calls).toBe(2);
        answerFirst(null);
        await vi.advanceTimersByTimeAsync(0);
        expect(answers).toEqual([null]); // "nothing stored" IS an answer
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops when cancelled, and asks nothing without a remote", async () => {
    vi.useFakeTimers();
    try {
      const remote = new FakeRemote();
      remote.failGet = true;
      const get = vi.spyOn(remote, "get");
      const cancel = cloudStore(remote).readUntilAnswered("ep", () => {});
      await vi.advanceTimersByTimeAsync(0);
      cancel();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(get).toHaveBeenCalledTimes(1);
      const onAnswer = vi.fn();
      new PlaybackPositions(new MemoryStorage()).readUntilAnswered(
        "ep",
        onAnswer,
      );
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(onAnswer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("legacy position recovery", () => {
  it(
    "an explicit claim moves a resume " + "point only to the claiming account",
    () => {
      const store = new MemoryStorage();
      store.setItem("savi.pos:show/episode", "65000");
      const positions = new PlaybackPositions(store);
      positions.setUser("alice");
      expect(positions.legacyPosition("cap-1", "show/episode")).toBe(65000);
      expect(positions.recoverLegacy("cap-1", "alice", "show/episode")).toBe(
        65000,
      );
      expect(positions.loadLocal("cap-1")?.positionMs).toBe(65000);
      positions.setUser("bob");
      expect(positions.loadLocal("cap-1")).toBeNull();
      expect(positions.legacyPosition("cap-1", "show/episode")).toBeNull();
    },
  );
  it(
    "preserves legacy data on account change or failed storage and honors " +
      "an explicit restore after autosave",
    () => {
      const store = new MemoryStorage();
      store.setItem("savi.pos:ep", "65000");
      const positions = new PlaybackPositions(store);
      positions.setUser("bob");
      expect(() => positions.recoverLegacy("ep", "alice")).toThrow(/account/i);
      positions.save("ep", 120000);
      expect(positions.recoverLegacy("ep", "bob")).toBe(65000);
      expect(positions.loadLocal("ep")?.positionMs).toBe(65000);
      store.setItem("savi.pos:ep", "65000");
      const failing = new PlaybackPositions({
        getItem: (k) => store.getItem(k),
        removeItem: (k) => store.removeItem(k),
        setItem: () => {
          throw Error("full");
        },
      });
      failing.setUser("alice");
      expect(() => failing.recoverLegacy("ep", "alice")).toThrow("full");
      expect(store.getItem("savi.pos:ep")).toBe("65000");
    },
  );
});

describe("resolveResumePositionMs", () => {
  it(
    "prefers the native checkpoint captured when a background sleep timer " +
      "fired",
    () => {
      expect(resolveResumePositionMs(300_359, 42_000, 600_000)).toBe(300_359);
    },
  );

  it(
    "honors a native restart tombstone instead of reviving an older web " +
      "checkpoint",
    () => {
      expect(resolveResumePositionMs(0, 42_000, 600_000)).toBe(0);
    },
  );

  it(
    "falls back to the web checkpoint " +
      "before the native app has stored one",
    () => {
      expect(resolveResumePositionMs(null, 42_000, 600_000)).toBe(42_000);
    },
  );
});

describe("playbackCheckpointDue", () => {
  it(
    "does not burn the save interval before playback reaches a resumable " +
      "position",
    () => {
      expect(playbackCheckpointDue(1_000, 10_000, 0)).toBe(false);
      expect(playbackCheckpointDue(MIN_RESUME_MS, 10_100, 0)).toBe(true);
    },
  );

  it("throttles later resumable checkpoints", () => {
    expect(playbackCheckpointDue(8_000, 14_999, 10_000)).toBe(false);
    expect(playbackCheckpointDue(8_000, 15_001, 10_000)).toBe(true);
  });
});
