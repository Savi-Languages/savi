import {
  MemoryStorage,
  FakeRemote,
  fakeHash,
  flushPromises,
  cloudStore,
} from "./playbackPosition.testFixtures";
import { describe, expect, it, vi } from "vitest";
import {
  decidedUpdatedAtMs,
  followsCloud,
  LATE_ANSWER_WINDOW_MS,
  newerPosition,
  openingPosition,
  PlaybackPositions,
  REMOTE_HOLD_MAX_MS,
  REMOTE_RETRY_MS,
  type RemotePositions,
  type StoredPosition,
} from "./playbackPosition";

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
