// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { queue } from "./instances";
import { mixListening } from "./offlineMixListening";
import { stubPoster } from "./offlineQueue.testFixtures";
import type { EventBatchPayload } from "./types";

const identity = vi.hoisted(() => ({ user: "qa", server: "local" }));
vi.mock("./instances", async () => {
  const { OfflineQueue, MemoryQueueStore } = await import("./offlineQueue");
  return {
    daemonApi: { hasBaseUrl: false },
    queue: new OfflineQueue(
      new MemoryQueueStore(),
      () => identity.user,
      () => JSON.stringify([identity.server, identity.user]),
    ),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps the owner and ID when retrying a short block", async () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Date, "now").mockImplementation(() => 1800000000000 + now);
  const audio = document.createElement("audio");
  const clip = { source: "private", start: 1000, end: 4000, saved: true };
  const failed = vi.fn();
  const listening = mixListening(audio, clip, "ja", failed);
  const api = { ...stubPoster().poster, token: "dev:qa" };
  const received: EventBatchPayload[] = [];
  api.postEvents = async (batch) => {
    received.push(batch);
    if (received.length === 1) throw new TypeError("Response lost");
    return { stored: 0, maxSeq: 1 };
  };
  audio.currentTime = 1;
  audio.playbackRate = 2;
  listening.start();
  now += 120;
  audio.currentTime = 1.24;
  listening.sample();
  identity.user = "second";
  now += 500;
  audio.currentTime = 2.24;
  listening.dispose();
  expect(await queue.count()).toBe(0);
  await queue.drain({ ...api, token: "dev:second" }, api);
  identity.user = "qa";
  identity.server = "other";
  await queue.drain(api, api);
  expect(received).toEqual([]);
  identity.server = "local";
  expect(await queue.count()).toBe(1);
  await queue.drain(api, api);
  expect(await queue.count()).toBe(1);
  await queue.drain(api, api);
  expect(await queue.count()).toBe(0);
  expect(received).toHaveLength(2);
  expect(received[0]).toEqual(received[1]);
  expect(received[0].sessions).toEqual([
    expect.objectContaining({
      id: expect.any(String),
      kind: "relisten",
      lang: "ja",
      engagedMs: 120,
      source: "relisten:Offline mix",
    }),
  ]);
  expect(JSON.stringify(received)).not.toContain("private");
  expect(failed).not.toHaveBeenCalled();
});
