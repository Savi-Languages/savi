import { expect, it, vi } from "vitest";
import {
  OfflineQueue,
  MemoryQueueStore,
  type EventPoster,
} from "./offlineQueue";
it("never posts an offline action under the next account", async () => {
  let owner: string | null = "alice";
  const queue = new OfflineQueue(new MemoryQueueStore(), () => owner);
  await queue.enqueue("markKnown", {
    id: "action-a",
    lang: "ja",
    lemma: "言葉",
  } as never);
  owner = "bob";
  const post = vi.fn();
  const api = { token: "dev:alice", markKnown: post } as unknown as EventPoster;
  await queue.drain(api, api);
  expect(post).not.toHaveBeenCalled();
  expect(await queue.count()).toBe(0);
  expect(await queue.retainedCount()).toBe(1);
  owner = "alice";
  await queue.drain(api, api);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await queue.count()).toBe(0);
});
it(
  "rejects unsigned event creation and " + "quarantines legacy unowned events",
  async () => {
    const store = new MemoryQueueStore();
    const legacy = new OfflineQueue(store);
    await legacy.enqueue("markKnown", {} as never);
    let owner: string | null = null;
    const queue = new OfflineQueue(store, () => owner);
    await expect(queue.enqueue("markKnown", {} as never)).rejects.toThrow(
      "Sign in",
    );
    owner = "bob";
    const api = {
      token: "dev:bob",
      markKnown: vi.fn(),
    } as unknown as EventPoster;
    await queue.drain(api, api);
    expect(api.markKnown).not.toHaveBeenCalled();
  },
);

it(
  "recovers unknown legacy events only after confirmation, preserving IDs " +
    "and other owners",
  async () => {
    const store = new MemoryQueueStore();
    await store.put({
      id: "legacy",
      ts: 1,
      kind: "markKnown",
      payload: { lang: "ja", lemma: "猫" },
    } as never);
    await store.put({
      id: "bob",
      ts: 2,
      account: "bob",
      kind: "markKnown",
      payload: { lang: "ja", lemma: "犬" },
    } as never);
    await store.put({
      id: "bob-import",
      ts: 3,
      kind: "netflixImport",
      payload: { account: "bob", sessions: [] },
    });
    const queue = new OfflineQueue(store, () => "alice");
    const api = {
      token: "dev:alice",
      markKnown: vi.fn(),
      postEvents: vi.fn(),
    } as unknown as EventPoster;
    await queue.drain(api, api);
    expect(api.markKnown).not.toHaveBeenCalled();
    expect(await queue.recoverableCount()).toBe(1);
    expect(await queue.recoverLegacy("alice")).toBe(1);
    expect((await store.getAll())[0]).toMatchObject({
      id: "legacy",
      ts: 1,
      account: "alice",
    });
    await queue.drain(api, api);
    expect(api.markKnown).toHaveBeenCalledTimes(1);
    expect((await store.getAll()).map((e) => e.id)).toEqual([
      "bob",
      "bob-import",
    ]);
    await expect(queue.recoverLegacy("bob")).rejects.toThrow(/account/i);
  },
);
it(
  "drains legacy events with established payload ownership without " +
    "assigning them to another user",
  async () => {
    const store = new MemoryQueueStore();
    await store.put({
      id: "old",
      ts: 1,
      kind: "targetFeedback",
      payload: { account: "alice", actions: [] },
    });
    let owner = "bob";
    const queue = new OfflineQueue(store, () => owner);
    const api = {
      token: "dev:bob",
      postEvents: vi.fn(),
    } as unknown as EventPoster;
    await queue.drain(api, api);
    expect(api.postEvents).not.toHaveBeenCalled();
    owner = "alice";
    await queue.drain({ ...api, token: "dev:alice" }, api);
    expect(api.postEvents).toHaveBeenCalledTimes(1);
  },
);
it(
  "does not post under a mismatched token and skips undeliverable daemon " +
    "events",
  async () => {
    const store = new MemoryQueueStore();
    const queue = new OfflineQueue(
      store,
      () => "alice",
      () => JSON.stringify(["https://savi.test", "alice"]),
    );
    await queue.enqueue("flag", { episodeId: "ep", lineId: 1 });
    await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" } as never);
    const cloud = {
      token: "dev:bob",
      markKnown: vi.fn(),
    } as unknown as EventPoster;
    const daemon = {
      hasBaseUrl: false,
      postFlag: vi.fn(),
    } as unknown as EventPoster;
    await queue.drain(cloud, daemon);
    expect(cloud.markKnown).not.toHaveBeenCalled();
    const stale = { ...daemon, token: "dev:bob", hasBaseUrl: true };
    await queue.drain({ ...cloud, token: "dev:alice" }, stale);
    expect(stale.postFlag).not.toHaveBeenCalled();
    expect(cloud.markKnown).toHaveBeenCalledTimes(1);
    await queue.enqueue("markKnown", { lang: "ja", lemma: "犬" } as never);
    await queue.drain({ ...cloud, token: "dev:alice" }, daemon);
    expect(cloud.markKnown).toHaveBeenCalledTimes(2);
    expect(daemon.postFlag).not.toHaveBeenCalled();
    expect(await queue.count()).toBe(1);
  },
);

it("preserves the original queue owner during recovery", async () => {
  const store = new MemoryQueueStore();
  const owner = JSON.stringify(["https://savi.test", "alice"]);
  const original = {
    id: "prior",
    ts: 1,
    kind: "markKnown" as const,
    payload: { lang: "ja", lemma: "猫" } as never,
  };
  await store.put({ ...original, owner });
  await store.put({ ...original, id: "unowned" });
  let key = JSON.stringify(["https://savi.test", "bob"]);
  let user = "bob";
  const q = new OfflineQueue(
    store,
    () => user,
    () => key,
  );
  expect(await q.recoverableCount()).toBe(1);
  expect(await q.recoverLegacy("bob")).toBe(1);
  const api = {
    token: "dev:bob",
    markKnown: vi.fn(),
  } as unknown as EventPoster;
  expect((await q.drain(api, api)).posted).toBe(1);
  user = "alice";
  key = JSON.stringify(["https://other.test", "alice"]);
  const alice = { ...api, token: "dev:alice" };
  expect((await q.drain(alice, alice)).posted).toBe(0);
  key = owner;
  expect((await q.drain(alice, alice)).posted).toBe(1);
});
