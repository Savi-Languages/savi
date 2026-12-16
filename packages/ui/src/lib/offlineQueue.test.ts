import { describe, expect, it } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  createQueueStore,
  type EventPoster,
} from "./offlineQueue";
import type {
  EngagementSessionPayload,
  EventBatchPayload,
  FlagPayload,
  HeardPayload,
  HeardTextPayload,
  MarkKnownPayload,
  ReviewRatePayload,
} from "./types";

interface PostedRecord {
  kind: "heard" | "heardText" | "flag" | "markKnown" | "session" | "review";
  payload: unknown;
}

function stubPoster(failWhen: (rec: PostedRecord) => boolean = () => false) {
  const posted: PostedRecord[] = [];
  const attempt = async (kind: PostedRecord["kind"], payload: unknown) => {
    const rec = { kind, payload };
    if (failWhen(rec)) throw new TypeError("fetch failed (network)");
    posted.push(rec);
  };
  const poster: EventPoster = {
    postHeard: async (p: HeardPayload) => {
      await attempt("heard", p);
      return { lemmas: 0 };
    },
    postHeardText: async (p: HeardTextPayload) => {
      await attempt("heardText", p);
      return { lemmas: 0 };
    },
    postFlag: async (p: FlagPayload) => {
      await attempt("flag", p);
      return { flagged: [] };
    },
    markKnown: async (p: MarkKnownPayload) => {
      await attempt("markKnown", p);
      return { ok: true };
    },
    postEvents: async (b: EventBatchPayload) => {
      await attempt("session", b);
      return { stored: b.sessions?.length ?? 0, maxSeq: 1 };
    },
    postReviewRate: async (p: ReviewRatePayload) => {
      await attempt("review", p);
      return { stored: 2, maxSeq: 1 };
    },
  };
  return { poster, posted };
}

const heard = (lineId: number): HeardPayload => ({
  episodeId: "ep1",
  lineId,
  mediaTimeMs: lineId * 1000,
});
const flag = (lineId: number): FlagPayload => ({ episodeId: "ep1", lineId });
const known: MarkKnownPayload = { lang: "ja", lemma: "屋根裏" };
const rate: ReviewRatePayload = {
  review: {
    id: "rev-1",
    lang: "es",
    lemma: "llevar",
    senseKey: "carry",
    gloss: "to carry",
    direction: "comprehension",
    rating: 3,
    selection: "urgency",
    occurredAtMs: 100,
    createdAtMs: 100,
  },
  encounter: {
    id: "enc-1",
    lang: "es",
    surface: "llevar",
    reading: null,
    pos: null,
    source: "review:session",
    encounterContext: "review_comprehension",
    gloss: "to carry",
    occurredAtMs: 100,
    createdAtMs: 100,
  },
};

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
      expect(posted[0].payload).toEqual(heard(0));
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
        { lang: "ja", text: "黙秘", source: "episode:S/E:line:3" },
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

describe("Netflix import delivery", () => {
  it(
    "keeps one viewing record atomic, retries stable IDs, and refuses " +
      "another account",
    async () => {
      const { buildImportedSessions } = await import("./netflixImport");
      const sessions = await buildImportedSessions(
        { title: "Film", date: "2026-09-01", ordinal: 0, line: 2 },
        { mediaType: "movie", tmdbId: 1, title: "Film", runtimeMinutes: 51 },
        {
          account: "ishaq",
          profile: "Ishaq",
          lang: "ja",
          timeZone: "UTC",
          now: Date.UTC(2026, 8, 4),
        },
      );
      const queue = new OfflineQueue(new MemoryQueueStore());
      await queue.enqueue(
        "netflixImport",
        { account: "ishaq", sessions },
        { id: "record-1" },
      );
      const other = { ...stubPoster().poster, token: "dev:leon" };
      expect((await queue.drain(other, other)).remaining).toBe(1);
      await queue.enqueue(
        "netflixImport",
        { account: "ishaq", sessions: [] },
        { id: "record-1" },
      );
      const failed = { ...stubPoster(() => true).poster, token: "dev:ishaq" };
      expect((await queue.drain(failed, failed)).remaining).toBe(1);
      const accepted = stubPoster();
      expect(
        await queue.drain({ ...accepted.poster, token: "dev:ishaq" }, other),
      ).toEqual({ posted: 1, remaining: 0 });
      expect(accepted.posted).toHaveLength(1);
      expect(accepted.posted[0].payload).toEqual({ sessions });
      expect(
        (accepted.posted[0].payload as EventBatchPayload).actions,
      ).toBeUndefined();
      expect(
        (accepted.posted[0].payload as EventBatchPayload).encounters,
      ).toBeUndefined();
    },
  );
});

it(
  "retains another account import " + "without blocking this account's queue",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const previous = await queue.enqueue(
      "netflixImport",
      { account: "old", sessions: [] },
      { ts: 1 },
    );
    const accepted = await queue.enqueue(
      "netflixImport",
      { account: "current", sessions: [] },
      { ts: 2 },
    );
    expect(await queue.pendingNetflixImports("current")).toEqual(
      new Set([accepted.id]),
    );
    const current = { ...stubPoster().poster, token: "dev:current" };
    expect(await queue.drain(current, current)).toEqual({
      posted: 1,
      remaining: 1,
    });
    const old = { ...stubPoster().poster, token: "dev:old" };
    expect(await queue.pendingNetflixImports("current")).toEqual(new Set());
    expect(await queue.pendingNetflixImports("old")).toEqual(
      new Set([previous.id]),
    );
    expect(await queue.drain(old, old)).toEqual({ posted: 1, remaining: 0 });
  },
);

it("retries vocabulary for its owner using the original event ID", async () => {
  let owner = "alice";
  let offline = true;
  const queue = new OfflineQueue(new MemoryQueueStore(), () => owner);
  const { posted, poster } = stubPoster(() => offline);
  Object.assign(poster, { token: "dev:alice" });
  const encounters = [
    {
      id: "contact-id",
      lang: "ja",
      surface: "学校",
      source: "reader:read",
      encounterContext: "line_incidental" as const,
      occurredAtMs: 1,
      createdAtMs: 1,
    },
  ];
  await queue.enqueue("vocabulary", { account: owner, encounters });
  await queue.drain(poster, poster);
  expect(await queue.count()).toBe(1);
  offline = false;
  owner = "bob";
  Object.assign(poster, { token: "dev:bob" });
  await queue.drain(poster, poster);
  expect(posted).toHaveLength(0);
  owner = "alice";
  Object.assign(poster, { token: "dev:alice" });
  await queue.drain(poster, poster);
  expect(posted[0].payload).toEqual({ encounters });
  expect(await queue.count()).toBe(0);
});

it(
  "keeps target feedback attached to its account across retries and account " +
    "changes",
  async () => {
    const store = new MemoryQueueStore();
    const queue = new OfflineQueue(store);
    const alice = stubPoster();
    const bob = stubPoster();
    Object.assign(alice.poster, { token: "dev:alice" });
    Object.assign(bob.poster, { token: "dev:bob" });
    const actions = [
      {
        id: "feedback-id",
        kind: "target_dismissed_known",
        lang: "es",
        lemma: "casa",
        source: "episode:1:S1E1",
        pos: null,
        intervalDays: null,
        occurredAtMs: 1,
        createdAtMs: 1,
      },
    ];
    await queue.enqueue("targetFeedback", { account: "alice", actions });
    await queue.drain(bob.poster, bob.poster);
    expect(bob.posted).toHaveLength(0);
    expect(await queue.count()).toBe(1);
    await queue.drain(alice.poster, alice.poster);
    expect(alice.posted[0].payload).toEqual({ actions });
    expect(await queue.count()).toBe(0);
  },
);

it(
  "overlays only this account's known " + "and show-scoped queued dismissals",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("targetFeedback", {
      account: "alice",
      actions: [
        {
          kind: "target_dismissed_known",
          lang: "es",
          lemma: "casa",
          source: "episode:2:S1E1",
        },
        {
          kind: "target_dismissed_not_this",
          lang: "es",
          lemma: "gato",
          source: "episode:1:S1E1",
        },
        {
          kind: "target_dismissed_not_this",
          lang: "es",
          lemma: "perro",
          source: "episode:10:S1E1",
        },
        {
          kind: "target_accepted",
          lang: "es",
          lemma: "mesa",
          source: "episode:1:S1E1",
        },
      ],
    });
    expect(await queue.pendingTargetDismissals("alice", "es", 1)).toEqual(
      new Set(["casa", "gato"]),
    );
    expect(await queue.pendingTargetDismissals("bob", "es", 1)).toEqual(
      new Set(),
    );
  },
);
