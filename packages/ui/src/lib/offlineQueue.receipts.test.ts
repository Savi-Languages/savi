import { stubPoster, heard } from "./offlineQueue.testFixtures";
import { expect, it } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  describeQueueDrain,
} from "./offlineQueue";
import type { HeardTextPayload } from "./types";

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

it.each([404, 409, 403, 429, 503])(
  "preserves episode grade order on HTTP %i",
  async (status) => {
    const queue = new OfflineQueue(new MemoryQueueStore(), () => "alice");
    const { poster, posted } = stubPoster();
    const event = {
      id: "a",
      lang: "ja",
      source: "review:episode",
      surface: "海",
      encounterContext: "bare" as const,
      occurredAtMs: 1,
      createdAtMs: 1,
    };
    const grades = ["removed", "removed", "other"].map((itemId, i) => ({
      itemId,
      rating: "episode_good",
      actionId: ["a", "b", "c"][i],
    }));
    for (const [i, grade] of grades.entries())
      await queue.enqueue("episodeGrade", grade, {
        id: "episodeGrade:" + grade.actionId,
        ts: i + 1,
      });
    await queue.enqueue(
      "vocabulary",
      { account: "alice", encounters: [event] },
      { id: "a", ts: 4 },
    );
    let reject = true;
    const sent: typeof grades = [];
    const cloud = {
      ...poster,
      token: "dev:alice",
      postEpisodeGrade: async (payload: (typeof grades)[number]) => {
        if (reject && payload.actionId === "a") throw { status };
        sent.push(payload);
      },
    };
    const first = await queue.drain(cloud, cloud);
    const conflict = status === 404 || status === 409;
    if (conflict) {
      expect(first).toEqual({ posted: 2, remaining: 2, gradeConflicts: 1 });
      expect(sent).toEqual([grades[2]]);
      expect(posted).toHaveLength(1);
      expect(await queue.pendingEpisodeGrades()).toEqual(new Set(["removed"]));
      expect(await queue.drain(cloud, cloud)).toEqual({
        posted: 0,
        remaining: 2,
        gradeConflicts: 1,
      });
    } else {
      expect(first).toEqual({ posted: 0, remaining: 4 });
      expect(sent).toEqual([]);
      expect(posted).toEqual([]);
    }
    reject = false;
    await queue.drain(cloud, cloud);
    const expected = conflict ? [grades[2], grades[0], grades[1]] : grades;
    expect(sent).toEqual(expected);
    expect(posted).toEqual([
      { kind: "session", payload: { encounters: [event] } },
    ]);
    expect(await queue.drain(cloud, cloud)).toEqual({
      posted: 0,
      remaining: 0,
    });
  },
);

it("reports episode and listening problems together", () => {
  const text = describeQueueDrain({
    posted: 3,
    remaining: 3,
    gradeConflicts: 2,
    conflicts: 1,
  });
  expect(text).toContain("2 episode ratings");
  expect(text).toContain("1 listening event");
  expect(text).not.toContain("unreachable");
});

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
