import { describe, expect, it } from "vitest";
import { targetAction } from "./targets";
import {
  MemoryQueueStore,
  OfflineQueue,
  createQueueStore,
  type EventPoster,
  describeQueueDrain,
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

it.each([404, 410, 501])(
  "keeps a 31-day-old upload after %i until its owner gets a receipt",
  async (status) => {
    const store = new MemoryQueueStore();
    let user = "A";
    const queue = new OfflineQueue(store, () => user);
    const original = {
      lang: "ja",
      text: "猫",
      eventId: "old-listen",
      requireReceipt: true,
      occurredAtMs: Date.now() - 31 * 86_400_000,
    };
    await queue.enqueue("heardText", original);
    await queue.enqueue("markKnown", { lang: "ja", lemma: "犬" });
    const { poster } = stubPoster();
    const attempts: HeardTextPayload[] = [];
    const unavailable = {
      ...poster,
      token: "dev:A",
      postHeardText: async (p: HeardTextPayload) => {
        attempts.push(p);
        throw { status };
      },
    };
    expect(await queue.drain(unavailable, poster)).toMatchObject({
      posted: 1,
      remaining: 1,
    });
    expect(attempts).toEqual([original]);
    user = "B";
    const recovered = new OfflineQueue(store, () => user);
    const online = {
      ...poster,
      get token() {
        return "dev:" + user;
      },
      postHeardText: async (p: HeardTextPayload) => {
        attempts.push(p);
        return { lemmas: 1, eventId: p.eventId };
      },
    };
    await recovered.drain(online, poster);
    expect(attempts).toHaveLength(1);
    user = "A";
    expect(await recovered.drain(online, poster)).toMatchObject({
      posted: 1,
      remaining: 0,
    });
    expect(attempts).toEqual([original, original]);
    expect(await store.count()).toBe(0);
  },
);

it("retains a recent strict upload when the server returns 410", async () => {
  const queue = new OfflineQueue(new MemoryQueueStore());
  await queue.enqueue("heardText", {
    lang: "ja",
    text: "雨",
    eventId: "a",
    requireReceipt: true,
    occurredAtMs: Date.now(),
  });
  const { poster } = stubPoster();
  poster.postHeardText = async () => {
    throw { status: 410 };
  };
  expect(await queue.drain(poster, poster)).toMatchObject({ remaining: 1 });
});

it(
  "accepts authoritative server expiry " +
    "even when the client clock disagrees",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heardText", { lang: "es", text: "gato" });
    const { poster } = stubPoster();
    poster.postHeardText = async () => ({ lemmas: 0, expired: true });
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 0,
      remaining: 0,
      expired: 1,
    });
    expect(
      describeQueueDrain({ posted: 0, remaining: 0, expired: 1 }),
    ).toContain("server declined");
  },
);

it(
  "reuses the durable heard event ID " + "after a lost reply and queue restart",
  async () => {
    const store = new MemoryQueueStore();
    const queue = new OfflineQueue(store);
    const payload = { lang: "es", text: "gato", occurredAtMs: Date.now() };
    const first = await queue.enqueue("heardText", payload);
    const attempts: HeardTextPayload[] = [];
    const { poster } = stubPoster();
    poster.postHeardText = async (p) => {
      attempts.push(p);
      if (attempts.length === 1) throw Error("Reply lost after server commit");
      return { lemmas: 1 };
    };
    expect((await queue.drain(poster, poster)).remaining).toBe(1);
    expect(
      (await new OfflineQueue(store).drain(poster, poster)).remaining,
    ).toBe(0);
    expect(attempts).toEqual([
      { ...payload, eventId: first.id },
      { ...payload, eventId: first.id },
    ]);
    const second = await queue.enqueue("heardText", payload);
    await queue.drain(poster, poster);
    expect(second.id).not.toBe(first.id);
    expect(attempts[2]).toEqual({ ...payload, eventId: second.id });
  },
);

it(
  "preserves a producer's event ID when moving a native event into a new " +
    "queue row",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const payload = {
      lang: "es",
      text: "gato",
      eventId: "native-event-1",
      occurredAtMs: Date.now(),
    };
    await queue.enqueue("heardText", payload, { id: "different-queue-row" });
    const { poster, posted } = stubPoster();
    await queue.drain(poster, poster);
    expect(posted[0].payload).toEqual(payload);
  },
);

it(
  "retains a conflicting heard event instead of silently losing it or " +
    "retrying with a new ID",
  async () => {
    const store = new MemoryQueueStore();
    const queue = new OfflineQueue(store);
    const event = await queue.enqueue("heardText", {
      lang: "es",
      text: "gato",
    });
    await queue.enqueue(
      "markKnown",
      { lang: "es", lemma: "perro" },
      { ts: event.ts + 1 },
    );
    const attempts: HeardTextPayload[] = [];
    const { poster } = stubPoster();
    poster.postHeardText = async (p) => {
      attempts.push(p);
      throw Object.assign(Error("ID conflict"), { status: 409 });
    };
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 1,
      remaining: 1,
      conflicts: 1,
    });
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 0,
      remaining: 1,
      conflicts: 1,
    });
    expect(await store.getAll()).toEqual([event]);
    expect(attempts.map((p) => p.eventId)).toEqual([event.id, event.id]);
  },
);

it("explains retained conflicts separately from connectivity failures", () => {
  expect(describeQueueDrain({ posted: 2, remaining: 1, conflicts: 1 })).toBe(
    "Sent 2. 1 listening event needs sync repair and remains safely stored; " +
      "1 total still queued.",
  );
  expect(describeQueueDrain({ posted: 1, remaining: 0 })).toBe(
    "Synced 1 event.",
  );
  expect(describeQueueDrain({ posted: 0, remaining: 2 })).toContain(
    "backend unreachable?",
  );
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
  "keeps target feedback attached to its account across retries and " +
    "account changes",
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

it("checks the owner per send and preserves unowned legacy rows", async () => {
  const store = new MemoryQueueStore();
  const line = { lang: "ja", text: "桜", source: "episode:S/E:line:3" };
  const legacy = new OfflineQueue(store);
  await legacy.enqueue("heardText", line);
  let user: string | null = "A";
  const queue = new OfflineQueue(store, () => user);
  await queue.enqueue("heardText", line);
  await queue.enqueue("heardText", line);
  const { poster, posted } = stubPoster();
  Object.defineProperty(poster, "token", { get: () => "dev:" + user });
  const send = poster.postHeardText;
  poster.postHeardText = async (payload) => {
    user = "B";
    return send(payload);
  };
  expect((await queue.drain(poster, poster)).posted).toBe(1);
  expect((await queue.drain(poster, poster)).posted).toBe(0);
  await queue.enqueue("heardText", { ...line, text: "猫" });
  expect((await queue.drain(poster, poster)).posted).toBe(1);
  expect(posted[1].payload).toMatchObject({ text: "猫" });
  user = "A";
  expect(await queue.drain(poster, poster)).toEqual({
    posted: 1,
    remaining: 0,
  });
  expect(await store.count()).toBe(1);
  expect(posted[2].payload).toMatchObject({ text: "桜" });
});

it("keeps offline playback and flags with their original login", async () => {
  const store = new MemoryQueueStore();
  let user = "a";
  const queue = new OfflineQueue(store, () => user);
  await new OfflineQueue(store).enqueue("flag", flag(0));
  await queue.enqueue("heard", heard(1));
  await queue.enqueue("flag", flag(2));
  const { poster, posted } = stubPoster();
  const a = {
    ...poster,
    token: "dev:a",
    usesAccount: (token?: string | null) => token === "dev:a",
  };
  const b = {
    ...poster,
    token: "dev:b",
    usesAccount: (token?: string | null) => token === "dev:b",
  };
  user = "b";
  expect((await queue.drain(b, b)).posted).toBe(0);
  user = "a";
  expect((await queue.drain(a, b)).posted).toBe(0);
  expect((await queue.drain(a, poster)).posted).toBe(0);
  expect((await queue.drain(a, a)).posted).toBe(2);
  expect(posted.map((p) => p.kind).sort()).toEqual(["flag", "heard"]);
  expect(await store.count()).toBe(1);
});

it(
  "retains strict-route uploads on old servers without blocking unrelated " +
    "work",
  async () => {
    const store = new MemoryQueueStore(),
      queue = new OfflineQueue(store);
    const original = {
      lang: "ja",
      text: "猫",
      eventId: "native-original",
      occurredAtMs: Date.now(),
      requireReceipt: true,
    };
    await queue.enqueue("heardText", original);
    await queue.enqueue("heard", heard(1));
    const { poster } = stubPoster();
    let attempts = 0;
    const receiptPoster = {
      ...poster,
      postHeardText: async () => {
        attempts++;
        throw { status: 404 };
      },
    };
    const result = await queue.drain(receiptPoster, poster);
    expect(result).toMatchObject({
      posted: 1,
      remaining: 1,
      waitingForServer: 1,
    });
    expect(describeQueueDrain(result)).toContain("compatible server");
    await queue.drain(receiptPoster, poster);
    expect(attempts).toBe(1);
    const accepted: unknown[] = [];
    const restored = {
      ...poster,
      postHeardText: async (p: HeardTextPayload) => {
        accepted.push(p);
        return { lemmas: 1, eventId: p.eventId };
      },
    };
    expect(await queue.drain(restored, poster)).toMatchObject({
      posted: 1,
      remaining: 0,
    });
    expect(accepted).toEqual([original]);
  },
);

it(
  "retains native events when a 200 " + "reply has no matching receipt",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heardText", {
      lang: "ja",
      text: "猫",
      eventId: "native-a",
      occurredAtMs: Date.now(),
      requireReceipt: true,
    });
    const { poster } = stubPoster();
    expect(await queue.drain(poster, poster)).toMatchObject({
      posted: 0,
      remaining: 1,
    });
    const wrong = {
      ...poster,
      postHeardText: async () => ({
        lemmas: 0,
        eventId: "someone-else",
      }),
    };
    expect(await queue.drain(wrong, poster)).toMatchObject({
      posted: 0,
      remaining: 1,
    });
    const expired = {
      ...poster,
      postHeardText: async () => ({
        lemmas: 0,
        eventId: "native-a",
        expired: true,
      }),
    };
    expect(await queue.drain(expired, poster)).toMatchObject({
      posted: 0,
      remaining: 1,
    });
  },
);

it("matches regional tags for current and legacy dismissals", async () => {
  const queue = new OfflineQueue(new MemoryQueueStore());
  const known = targetAction(
    { mediaType: "tv", tmdbId: 1, season: 1, episode: 2, title: "Test" },
    "ja-JP",
    "著しい",
    "target_dismissed_known",
  );
  expect(known.lang).toBe("ja");
  await queue.enqueue("targetFeedback", {
    account: "alice",
    actions: [
      known,
      {
        kind: "target_dismissed_not_this",
        lang: " JA_jp ",
        lemma: "秩序",
        source: known.source,
      },
      { ...known, lang: "en-US", lemma: "order" },
      { ...known, lang: null, lemma: "invalid" },
      { ...known, lang: " ", lemma: "empty" },
    ],
  });
  for (const tag of ["ja-JP", "JA_jp", "ja"]) {
    expect(await queue.pendingTargetDismissals("alice", tag, 1)).toEqual(
      new Set(["著しい", "秩序"]),
    );
  }
  expect(await queue.pendingTargetDismissals("alice", "ja", 2)).toEqual(
    new Set(["著しい"]),
  );
  expect(await queue.pendingTargetDismissals("alice", "en", 1)).toEqual(
    new Set(["order"]),
  );
  expect(await queue.pendingTargetDismissals("alice", "", 1)).toEqual(
    new Set(),
  );
  expect(await queue.pendingTargetDismissals("bob", "ja-JP", 1)).toEqual(
    new Set(),
  );
});

it(
  "retries the original desktop " + "line and keeps later plays distinct",
  async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heard", heard(0), { id: "first", ts: 10 });
    await queue.enqueue("heard", heard(0), { id: "later", ts: 20 });
    const { poster, posted } = stubPoster();
    const post = poster.postHeard;
    poster.postHeard = async (payload) => {
      await post(payload);
      throw new TypeError("Response lost");
    };
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 0,
      remaining: 2,
    });
    poster.postHeard = post;
    expect(await queue.drain(poster, poster)).toEqual({
      posted: 2,
      remaining: 0,
    });
    expect(posted.map(({ payload }) => payload)).toEqual([
      { ...heard(0), queueId: "first", occurredAtMs: 10 },
      { ...heard(0), queueId: "first", occurredAtMs: 10 },
      { ...heard(0), queueId: "later", occurredAtMs: 20 },
    ]);
  },
);

it("replays a pending episode grade once for its owner", async () => {
  let account = "alice";
  const queue = new OfflineQueue(
    new MemoryQueueStore(),
    () => account,
    () => JSON.stringify(["https://example.test", account]),
  );
  const grade = {
    itemId: "first",
    rating: "episode_hard",
    actionId: "same-action",
  } as const;
  for (let attempt = 0; attempt < 2; attempt++)
    await queue.enqueue("episodeGrade", grade, { id: grade.actionId });
  const sent: unknown[] = [];
  let offline = true;
  const cloud = {
    ...stubPoster().poster,
    get token() {
      return "dev:" + account;
    },
    postEpisodeGrade: async (p: unknown) => {
      if (offline) throw new TypeError("Offline");
      sent.push(p);
    },
  };
  await queue.drain(cloud, cloud);
  expect(await queue.pendingEpisodeGrades()).toEqual(new Set(["first"]));
  account = "bob";
  offline = false;
  await queue.drain(cloud, cloud);
  expect(await queue.pendingEpisodeGrades()).toEqual(new Set());
  expect(sent).toEqual([]);
  account = "alice";
  await queue.drain(cloud, cloud);
  await queue.drain(cloud, cloud);
  expect(sent).toEqual([grade]);
  expect(await queue.pendingEpisodeGrades()).toEqual(new Set());
});
