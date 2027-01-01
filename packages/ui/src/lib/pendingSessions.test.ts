import { expect, it, vi } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  type EventPoster,
} from "./offlineQueue";

const start = Date.UTC(2026, 10, 2, 3, 59);
const session = {
  kind: "listen" as const,
  id: "block",
  lang: "ja",
  startedAtMs: start,
  endedAtMs: start + 1500,
  engagedMs: 1500,
  tzOffsetMin: -300,
  createdAtMs: start + 1520,
};
function setup() {
  let user = "qa";
  let server = "first";
  const store = new MemoryQueueStore();
  const q = new OfflineQueue(
    store,
    () => user,
    () => JSON.stringify([server, user]),
  );
  return {
    q,
    store,
    switchTo(owner: string, host = "first") {
      user = owner;
      server = host;
    },
  };
}

it("scopes measured starts by account and server", async () => {
  const { q, switchTo } = setup();
  await q.enqueue("session", session, { id: "a" });
  await q.enqueue("session", session, { id: "a" });
  await q.enqueue("session", { ...session, id: "skip", engagedMs: 0 });
  await q.enqueue("session", {
    ...session,
    id: "other",
    lang: "en",
    startedAtMs: 1,
  });
  await q.enqueue("markKnown", { lang: "ja", lemma: "rain" });
  expect(await q.pendingActivityStarts("ja")).toEqual([start]);
  expect(await q.pendingActivityStarts("fr")).toEqual([]);
  expect((await q.pendingActivityStarts("")).sort()).toEqual([1, start]);
  switchTo("second");
  expect(await q.pendingActivityStarts("ja")).toEqual([]);
  switchTo("qa", "elsewhere");
  expect(await q.pendingActivityStarts("ja")).toEqual([]);
});

it("tracks Reader word saves, excluding listening and reviews", async () => {
  const { q } = setup();
  const changed = vi.fn();
  q.onActivityChanged(changed);
  const add = (source: string) =>
    q.enqueue("vocabulary", {
      account: "qa",
      encounters: [
        {
          id: source,
          lang: "ja",
          surface: "雨",
          source,
          encounterContext: "line_incidental",
          occurredAtMs: start,
          createdAtMs: start,
        },
      ],
    });
  await add("reader:listen");
  await add("review:episode");
  expect(await q.pendingActivityStarts("ja")).toEqual([]);
  await add("reader:read");
  expect(changed.mock.calls).toEqual([["pending"]]);
  expect(await q.pendingActivityStarts("ja")).toEqual([start]);
  expect(await q.pendingActivityStarts("en")).toEqual([]);
  const api = {
    token: "dev:qa",
    postEvents: vi.fn().mockResolvedValue({}),
  } as unknown as EventPoster;
  await q.drain(api, api);
  expect(changed.mock.calls).toEqual([["pending"], ["synced"]]);
});

it("rejects a storage read that finishes under another account", async () => {
  const { q, store, switchTo } = setup();
  await q.enqueue("session", session);
  const rows = await store.getAll();
  vi.spyOn(store, "getAll").mockImplementationOnce(async () => {
    switchTo("someone");
    return rows;
  });
  await expect(q.pendingActivityStarts("ja")).rejects.toThrow(/account/i);
});

it("notifies once per batch and keeps rejected blocks", async () => {
  const { q } = setup();
  const changed = vi.fn();
  const off = q.onActivityChanged(changed);
  const postEvents = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({});
  const api = { token: "dev:qa", postEvents } as unknown as EventPoster;
  await q.enqueue("session", session);
  await q.enqueue("session", {
    ...session,
    id: "next",
    startedAtMs: start + 10,
  });
  expect(changed.mock.calls).toEqual([["pending"], ["pending"]]);
  await q.drain(api, api);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(await q.pendingActivityStarts("ja")).toHaveLength(2);
  await q.drain(api, api);
  expect(await q.pendingActivityStarts("ja")).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(3);
  expect(changed).toHaveBeenLastCalledWith("synced");
  off();
  await q.enqueue("session", session);
  expect(changed).toHaveBeenCalledTimes(3);
});
