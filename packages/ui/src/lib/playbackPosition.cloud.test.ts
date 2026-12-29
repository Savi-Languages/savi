import {
  MemoryStorage,
  clock,
  FakeRemote,
  fakeHash,
  flushPromises,
  cloudStore,
} from "./playbackPosition.testFixtures";
import { describe, expect, it, vi } from "vitest";
import {
  PlaybackPositions,
  REMOTE_INTERVAL_MS,
  noticeMissingRoute,
  playbackKeyHash,
} from "./playbackPosition";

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
