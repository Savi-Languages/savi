import { stubPoster, heard, flag } from "./offlineQueue.testFixtures";
import { describe, expect, it } from "vitest";
import { targetAction } from "./targets";
import { MemoryQueueStore, OfflineQueue } from "./offlineQueue";
import type { EventBatchPayload } from "./types";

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
