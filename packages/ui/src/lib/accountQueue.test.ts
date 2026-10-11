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
  const api = { markKnown: post } as unknown as EventPoster;
  await queue.drain(api, api);
  expect(post).not.toHaveBeenCalled();
  expect(await queue.count()).toBe(0);
  expect(await queue.retainedCount()).toBe(1);
  owner = "alice";
  await queue.drain(api, api);
  expect(post).toHaveBeenCalledTimes(1);
  expect(await queue.count()).toBe(0);
});
it("rejects unsigned event creation and quarantines legacy unowned events", async () => {
  const store = new MemoryQueueStore();
  const legacy = new OfflineQueue(store);
  await legacy.enqueue("markKnown", {} as never);
  let owner: string | null = null;
  const queue = new OfflineQueue(store, () => owner);
  await expect(queue.enqueue("markKnown", {} as never)).rejects.toThrow(
    "Sign in",
  );
  owner = "bob";
  const api = { markKnown: vi.fn() } as unknown as EventPoster;
  await queue.drain(api, api);
  expect(api.markKnown).not.toHaveBeenCalled();
});
