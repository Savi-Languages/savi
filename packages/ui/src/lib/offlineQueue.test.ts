import { describe, expect, it } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  createQueueStore,
  type EventPoster,
} from "./offlineQueue";
import type { FlagPayload, HeardPayload, HeardTextPayload, MarkKnownPayload } from "./types";

interface PostedRecord {
  kind: "heard" | "heardText" | "flag" | "markKnown";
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
  };
  return { poster, posted };
}

const heard = (lineId: number): HeardPayload => ({ episodeId: "ep1", lineId, mediaTimeMs: lineId * 1000 });
const flag = (lineId: number): FlagPayload => ({ episodeId: "ep1", lineId });
const known: MarkKnownPayload = { lang: "ja", lemma: "屋根裏" };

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
  it("posts queued events oldest-first, routing each kind to the right endpoint", async () => {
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
  });

  it("routes each kind to the right backend (heardText + markKnown → cloud)", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
    await queue.enqueue("heardText", { lang: "ja", text: "黙秘", source: "episode:S/E:line:3" }, { id: "b", ts: 2 });
    await queue.enqueue("flag", flag(4), { id: "c", ts: 3 });
    await queue.enqueue("markKnown", known, { id: "d", ts: 4 });

    const cloud = stubPoster();
    const daemon = stubPoster();
    await queue.drain(cloud.poster, daemon.poster);

    expect(daemon.posted.map((p) => p.kind).sort()).toEqual(["flag", "heard"]);
    expect(cloud.posted.map((p) => p.kind).sort()).toEqual(["heardText", "markKnown"]);
  });

  it("stops on the first network failure and keeps the failed + later events", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    await queue.enqueue("heard", heard(0), { id: "a", ts: 1 });
    await queue.enqueue("flag", flag(1), { id: "b", ts: 2 });
    await queue.enqueue("heard", heard(2), { id: "c", ts: 3 });

    const { poster, posted } = stubPoster((rec) => rec.kind === "flag");
    const result = await queue.drain(poster, poster);

    expect(result).toEqual({ posted: 1, remaining: 2 });
    expect(posted.map((p) => p.kind)).toEqual(["heard"]);
    expect(await queue.count()).toBe(2);

    // Recovery: a later drain with a healthy poster flushes the rest, in order.
    const retry = stubPoster();
    expect(await queue.drain(retry.poster, retry.poster)).toEqual({ posted: 2, remaining: 0 });
    expect(retry.posted.map((p) => p.kind)).toEqual(["flag", "heard"]);
  });

  it("is single-flight: a drain started while one is running posts nothing", async () => {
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
    };

    const first = queue.drain(slowPoster, slowPoster);
    const second = await queue.drain(slowPoster, slowPoster); // returns immediately, no double-post
    expect(second.posted).toBe(0);
    release();
    expect(await first).toEqual({ posted: 1, remaining: 0 });
    expect(posted).toHaveLength(1);
  });

  it("drains an empty queue as a no-op", async () => {
    const queue = new OfflineQueue(new MemoryQueueStore());
    const { poster, posted } = stubPoster();
    expect(await queue.drain(poster, poster)).toEqual({ posted: 0, remaining: 0 });
    expect(posted).toHaveLength(0);
  });
});

describe("createQueueStore", () => {
  it("falls back to the in-memory store when indexedDB is unavailable (node)", () => {
    expect(typeof indexedDB).toBe("undefined");
    expect(createQueueStore()).toBeInstanceOf(MemoryQueueStore);
  });
});
