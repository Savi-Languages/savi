import {
  stubPoster,
  heard,
  flag,
  known,
  rate,
  type PostedRecord,
} from "./offlineQueue.testFixtures";
import { describe, expect, it } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  createQueueStore,
  type EventPoster,
} from "./offlineQueue";
import type { EngagementSessionPayload, EventBatchPayload } from "./types";

describe("MemoryQueueStore via OfflineQueue.enqueue", () => {
  it("stores events and reports counts", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
    await queue.enqueue("flag", flag(1), { id: "b", ts: 2 });
    expect(await queue.count()).toBe(2);
  });

  it("generates an id and ts when omitted", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const ev = await queue.enqueue("markKnown", known);
    expect(ev.id).toBeTruthy();
    expect(ev.ts).toBeGreaterThan(0);
    expect(await queue.count()).toBe(1);
  });

  it("dedupes by id — re-enqueueing the same id keeps one copy", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("flag", flag(1), { id: "same", ts: 1 });
    await queue.enqueue("flag", flag(1), { id: "same", ts: 5 });
    expect(await queue.count()).toBe(1);
    const { poster, posted } = stubPoster();
    await queue.drain(poster, poster);
    expect(posted).toHaveLength(1);
  });
});

describe("OfflineQueue.drain", () => {
  it(
    "posts queued events oldest-first, routing each kind to the right " +
      "endpoint",
    async () => {
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue("markKnown", known, { id: "c", ts: 30 });
      await queue.enqueue("heard", heard(0), { id: "a", ts: 10 });
      await queue.enqueue("flag", flag(1), { id: "b", ts: 20 });

      const { poster, posted } = stubPoster();
      const result = await queue.drain(poster, poster);

      expect(result).toEqual({ posted: 3, remaining: 0 });
      expect(posted.map((p) => p.kind)).toEqual(["heard", "flag", "markKnown"]);
      expect(posted[0].payload).toEqual({
        ...heard(0),
        queueId: "a",
        occurredAtMs: 10,
      });
      expect(posted[1].payload).toEqual({
        ...flag(1),
        queueId: "b",
        occurredAtMs: 20,
      });
      expect(await queue.count()).toBe(0);
    },
  );

  it(
    "routes each kind to the right backend (heardText + markKnown + review " +
      "→ cloud)",
    async () => {
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
      await queue.enqueue(
        "heardText",
        {
          lang: "ja",
          text: "黙秘",
          source: "episode:S/E:line:3",
          occurredAtMs: Date.now(),
        },
        { id: "b", ts: 2 },
      );
      await queue.enqueue("flag", flag(4), { id: "c", ts: 3 });
      await queue.enqueue("markKnown", known, { id: "d", ts: 4 });
      await queue.enqueue("review", rate, { id: "e", ts: 5 });

      const cloud = stubPoster();
      const daemon = stubPoster();
      await queue.drain(cloud.poster, daemon.poster);

      expect(daemon.posted.map((p) => p.kind).sort()).toEqual([
        "flag",
        "heard",
      ]);
      expect(cloud.posted.map((p) => p.kind).sort()).toEqual([
        "heardText",
        "markKnown",
        "review",
      ]);
      // The rate payload arrives intact — the cloud call is what carries the
      // client-generated UUIDs that make retries idempotent.
      expect(cloud.posted.find((p) => p.kind === "review")?.payload).toEqual(
        rate,
      );
    },
  );

  it(
    "stops on the first network failure " +
      "and keeps the failed + later events",
    async () => {
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
      await queue.enqueue("flag", flag(1), { id: "b", ts: 2 });
      await queue.enqueue("heard", heard(2), { id: "c", ts: 3 });

      const { poster, posted } = stubPoster((rec) => rec.kind === "flag");
      const result = await queue.drain(poster, poster);

      expect(result).toEqual({ posted: 1, remaining: 2 });
      expect(posted.map((p) => p.kind)).toEqual(["heard"]);
      expect(await queue.count()).toBe(2);

      // Recovery: a later drain with a healthy poster flushes the rest, in
      // order.
      const retry = stubPoster();
      expect(await queue.drain(retry.poster, retry.poster)).toEqual({
        posted: 2,
        remaining: 0,
      });
      expect(retry.posted.map((p) => p.kind)).toEqual(["flag", "heard"]);
    },
  );

  it(
    "is single-flight: a drain started " + "while one is running posts nothing",
    async () => {
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const posted: PostedRecord[] = [];
      const slowPoster: EventPoster = {
        postHeard: async (p) => {
          await gate;
          posted.push({ kind: "heard", payload: p });
          return { lemmas: 0 };
        },
        postHeardText: async () => ({ lemmas: 0 }),
        postFlag: async () => ({ flagged: [] }),
        markKnown: async () => ({ ok: true }),
        postEvents: async () => ({ stored: 1, maxSeq: 1 }),
        postReviewRate: async () => ({ stored: 0, maxSeq: 0 }),
      };

      const first = queue.drain(slowPoster, slowPoster);
      // returns immediately, no double-post
      const second = await queue.drain(slowPoster, slowPoster);
      expect(second.posted).toBe(0);
      release();
      expect(await first).toEqual({ posted: 1, remaining: 0 });
      expect(posted).toHaveLength(1);
    },
  );

  it("delivers new events requested during a post", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const { poster, posted } = stubPoster();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const post = poster.postHeard;
    poster.postHeard = async (payload) => {
      entered();
      await gate;
      return post(payload);
    };
    await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
    const first = queue.drain(poster, poster);
    await started;
    await queue.enqueue("flag", flag(1), { id: "b", ts: 2 });
    expect((await queue.drain(poster, poster)).posted).toBe(0);
    release();
    expect(await first).toEqual({ posted: 2, remaining: 0 });
    expect(posted.map((row) => row.kind)).toEqual(["heard", "flag"]);
  });

  it("drains an empty queue as a no-op", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const { poster, posted } = stubPoster();
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 0,
      remaining: 0,
    });
    expect(posted).toHaveLength(0);
  });

  it("stops on failure despite a second sync request", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const { poster } = stubPoster();
    let complete!: () => void;
    let attempts = 0;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    poster.postHeard = async () => {
      attempts++;
      await pending;
      throw Error("offline");
    };
    await queue.enqueue("heard", heard(0));
    const first = queue.drain(poster, poster);
    await queue.drain(poster, poster);
    complete();
    expect(await first).toEqual({ posted: 0, remaining: 1 });
    expect(attempts).toBe(1);
  });
});

describe("createQueueStore", () => {
  it(
    "falls back to the in-memory store " +
      "when indexedDB is unavailable (node)",
    () => {
      expect(typeof indexedDB).toBe("undefined");
      expect(createQueueStore()).toBeInstanceOf(MemoryQueueStore);
    },
  );
});

describe("engagement sessions route to the cloud", () => {
  const session = (id: string): EngagementSessionPayload => ({
    id,
    kind: "relisten",
    lang: "es",
    source: "relisten:Show/S01E01",
    engagedMs: 60_000,
    startedAtMs: 1_753_189_200_000,
    endedAtMs: 1_753_189_260_000,
    tzOffsetMin: -180,
    createdAtMs: 1_753_189_260_000,
  });

  it("posts to the cloud poster, not the daemon", async () => {
    // Web has no daemon at all, and the relisten player runs on both hosts —
    // routing this to the daemon would strand every browser user's time.
    const cloud = stubPoster();
    const daemon = stubPoster();
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("session", session("s1"));

    const result = await queue.drain(cloud.poster, daemon.poster);

    expect(result).toEqual({ posted: 1, remaining: 0 });
    expect(cloud.posted.map((p) => p.kind)).toEqual(["session"]);
    expect(daemon.posted).toEqual([]);
    expect((cloud.posted[0].payload as EventBatchPayload).sessions).toEqual([
      session("s1"),
    ]);
  });

  it("keeps offline study time with the account that recorded it", async () => {
    let owner = "first";
    const queue = new OfflineQueue(new MemoryQueueStore(), () => owner);
    await queue.enqueue("session", session("first-session"));
    owner = "second";
    await queue.enqueue("session", session("second-session"));
    const second = stubPoster();
    const signedIn = { ...second.poster, token: "dev:second" };
    await queue.drain(signedIn, signedIn);
    expect(second.posted.map((e) => e.payload)).toEqual([
      { sessions: [session("second-session")] },
    ]);
    owner = "first";
    const first = stubPoster();
    const returned = { ...first.poster, token: "dev:first" };
    await queue.drain(returned, returned);
    expect(first.posted.map((e) => e.payload)).toEqual([
      { sessions: [session("first-session")] },
    ]);
  });

  it(
    "keeps a late clock flush bound " + "to the original server and account",
    async () => {
      let user = "second";
      let server = "https://other.example";
      const scope = () => JSON.stringify([server, user]);
      const queue = new OfflineQueue(new MemoryQueueStore(), () => user, scope);
      const original = JSON.stringify(["https://first.example", "first"]);
      await queue.enqueue("session", session("clock"), {
        owner: "first",
        scope: original,
      });
      expect(await queue.count()).toBe(0);
      user = "first";
      expect(await queue.count()).toBe(0);
      server = "https://first.example";
      expect(await queue.count()).toBe(1);
    },
  );

  it("flushes an open clock to the account that started it", async () => {
    const store = new MemoryQueueStore();
    let owner = "first";
    const queue = new OfflineQueue(store, () => owner);
    owner = "second";
    const second = stubPoster();
    const api = { ...second.poster, token: "dev:second" };
    // An open clock can flush after the next account has signed in.
    await queue.enqueue("session", session("first-clock"), { owner: "first" });
    expect(await queue.count()).toBe(0);
    expect(await queue.drain(api, api)).toEqual({ posted: 0, remaining: 0 });
    owner = "first";
    expect(await queue.count()).toBe(1);
    expect((await store.getAll())[0].account).toBe(owner);
  });

  it("stops when the account changes during a post", async () => {
    let owner = "first";
    const queue = new OfflineQueue(new MemoryQueueStore(), () => owner);
    await queue.enqueue("session", session("a"), { ts: 1 });
    await queue.enqueue("session", session("b"), { ts: 2 });
    const cloud = stubPoster();
    const api = {
      ...cloud.poster,
      get token() {
        return "dev:" + owner;
      },
      async postEvents(batch: EventBatchPayload) {
        owner = "second";
        return cloud.poster.postEvents(batch);
      },
    };
    expect(await queue.drain(api, api)).toEqual({ posted: 1, remaining: 0 });
    expect(cloud.posted[0].payload).toEqual({ sessions: [session("a")] });
    expect(await queue.count()).toBe(0);
    owner = "first";
    expect(await queue.count()).toBe(1);
  });

  it(
    "posts whole milliseconds for a " + "session queued with fractional times",
    async () => {
      // 0.76.4 previews queued rows like this; the server 422s them and the
      // queue stops at the first failure, so they must be repaired on the way
      // out or everything queued behind them stays stuck.
      const cloud = stubPoster();
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue("session", {
        ...session("s1"),
        engagedMs: 59_999.6,
        startedAtMs: 1_753_189_200_000.4,
        endedAtMs: 1_753_189_260_885.01,
      });

      await queue.drain(cloud.poster, stubPoster().poster);

      expect(
        (cloud.posted[0].payload as EventBatchPayload).sessions?.[0],
      ).toMatchObject({
        engagedMs: 60_000,
        startedAtMs: 1_753_189_200_000,
        endedAtMs: 1_753_189_260_885,
      });
    },
  );

  it("keeps the session queued when the push fails", async () => {
    const cloud = stubPoster((rec) => rec.kind === "session");
    const daemon = stubPoster();
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("session", session("s1"));

    const result = await queue.drain(cloud.poster, daemon.poster);
    expect(result.posted).toBe(0);
    expect(result.remaining).toBe(1);
  });
});
