import { beforeEach, expect, it, vi } from "vitest";
import {
  MemoryQueueStore,
  OfflineQueue,
  type EventPoster,
} from "./offlineQueue";
import { episodeRating } from "./episodeRating";
import type { WatchReviewItem } from "./watchReview";

const doubles = vi.hoisted(() => ({
  request: vi.fn(),
  confirm: vi.fn(),
  observe: vi.fn(),
  drain: vi.fn(),
  check: vi.fn(async () => {}),
}));
let store: MemoryQueueStore;
let queue: OfflineQueue;
let owner: string;
vi.mock("./instances", () => ({
  api: { token: "dev:alice" },
  get queue() {
    return queue;
  },
  drainSoon: doubles.drain,
}));
vi.mock("./readingStudy", () => ({ segmentReadingText: vi.fn() }));
vi.mock("./wordHistory", () => ({ recordLineCheck: doubles.check }));
vi.mock("./localEvidence", () => ({
  learnerKey: () => "test",
  observe: doubles.observe,
}));
vi.mock("./watchReview", () => ({ watchReviewRequest: doubles.request }));
vi.mock("./studyProgress", () => ({
  studyProgress: () => ({ confirm: doubles.confirm }),
}));

const target = {
  id: "first",
  lang: "ja",
  state: "scheduled",
  focus: "食べる",
  episodeId: "episode",
  lineText: "ここで食べる。",
  meaning: "eat",
  dueAtMs: 123,
  schedule: {
    anchor_ms: 100,
    reviews: 3,
    stability: 2,
    difficulty: 4,
  },
} as WatchReviewItem;

beforeEach(() => {
  vi.resetAllMocks();
  owner = "alice";
  store = new MemoryQueueStore();
  queue = new OfflineQueue(
    store,
    () => owner,
    () => JSON.stringify(["http://127.0.0.1", owner]),
  );
});

it("queues on pagehide without waiting for a stalled save", async () => {
  let fail!: () => void;
  doubles.request.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = () => reject(new TypeError("Connection closed"));
    }),
  );
  const held = episodeRating(target, 3);
  const online = held.save();
  const leaving = held.save(true);
  const snapshot = await store.getAll();
  fail();
  await Promise.all([online, leaving]);
  expect(snapshot).toContainEqual(
    expect.objectContaining({
      kind: "episodeGrade",
      payload: {
        itemId: target.id,
        rating: "good",
        actionId: doubles.request.mock.calls[0][2].actionId,
        history: { direction: "reading", at: expect.any(Number) },
      },
    }),
  );
  expect(await store.getAll()).toHaveLength(2);
  expect(doubles.request).toHaveBeenCalledTimes(1);
  expect(doubles.observe).toHaveBeenCalledTimes(1);
  expect(doubles.check).toHaveBeenCalledExactlyOnceWith(
    target,
    doubles.request.mock.calls[0][2].actionId,
    expect.any(Number),
    "reading",
    3,
  );
});

it("keeps production separate and ignores undone grades", async () => {
  episodeRating(target, 1);
  expect(doubles.check).not.toHaveBeenCalled();
  const held = episodeRating(target, 3, { production: true });
  await held.save(true);
  expect(doubles.check).toHaveBeenCalledExactlyOnceWith(
    target,
    expect.any(String),
    expect.any(Number),
    "production",
    3,
  );
  expect(doubles.observe.mock.calls[0][2]).toBe("production");
});

it("records a listening miss only for its original account", async () => {
  const audio = { ...target, learningKind: "listening" } as const;
  const held = episodeRating(audio, 1, { heard: true });
  await held.save(true);
  expect(doubles.check).toHaveBeenCalledExactlyOnceWith(
    audio,
    expect.any(String),
    expect.any(Number),
    "listening",
    1,
  );
  const next = episodeRating(target, 4);
  owner = "bob";
  await next.save(true);
  expect(doubles.check).toHaveBeenCalledOnce();
});

it("keeps a grade without crediting unheard audio", async () => {
  const audio = { ...target, learningKind: "listening" } as const;
  await episodeRating(audio, 4).save(true);
  expect((await store.getAll()).map((row) => row.kind).sort()).toEqual([
    "episodeGrade",
    "vocabulary",
  ]);
  expect(doubles.check).not.toHaveBeenCalled();
  expect(doubles.observe).not.toHaveBeenCalled();
  expect(
    (await store.getAll()).find((row) => row.kind === "episodeGrade")!.payload,
  ).not.toHaveProperty("history");
});

it("reuses the grade ID after pagehide and a slow reply", async () => {
  let finish!: (value: WatchReviewItem) => void;
  doubles.request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const held = episodeRating(target, 4);
  const online = held.save();
  const leaving = held.save(true);
  expect(held.canUndo()).toBe(false);
  await leaving;
  const saved = { ...target, dueAtMs: 91000 };
  finish(saved);
  expect(await online).toEqual(saved);
  expect(held.canUndo()).toBe(false);
  const events = await store.getAll();
  const actionId = doubles.request.mock.calls[0][2].actionId;
  expect(events).toHaveLength(2);
  expect(
    events.find((event) => event.kind === "episodeGrade")?.payload,
  ).toEqual({
    itemId: target.id,
    rating: "easy",
    actionId,
    history: doubles.request.mock.calls[0][2].history,
  });
  expect(doubles.observe).toHaveBeenCalledTimes(1);
  expect(doubles.confirm).toHaveBeenCalledWith(saved);
});

it.each([true, false])(
  "keeps the Japanese grade alongside its exposure (leaving %s)",
  async (leaving) => {
    doubles.request.mockRejectedValueOnce(new TypeError("Offline"));
    const held = episodeRating(target, 2);
    const original = structuredClone(target);
    expect(await store.getAll()).toEqual([]);
    expect(doubles.request).not.toHaveBeenCalled();
    await Promise.all([held.save(leaving), held.save(leaving)]);
    const rows = await store.getAll();
    expect(rows.map((r) => r.kind).sort()).toEqual([
      "episodeGrade",
      "vocabulary",
    ]);
    expect(await queue.pendingEpisodeGrades()).toEqual(new Set(["first"]));
    const grade = rows.find((row) => row.kind === "episodeGrade")!.payload;
    expect(grade).toEqual({
      itemId: "first",
      rating: "hard",
      actionId: expect.any(String),
      history: { direction: "reading", at: expect.any(Number) },
    });
    expect(doubles.request).toHaveBeenCalledTimes(leaving ? 0 : 1);
    if (!leaving)
      expect(doubles.request.mock.calls[0][2].actionId).toBe(grade.actionId);
    const postEpisodeGrade = vi.fn(async () => {});
    const postEvents = vi.fn(async () => ({ stored: 1, maxSeq: 1 }));
    const poster = {
      get token() {
        return "dev:" + owner;
      },
      postEpisodeGrade,
      postEvents,
    } as unknown as EventPoster;
    owner = "bob";
    await queue.drain(poster, poster);
    expect(postEpisodeGrade).not.toHaveBeenCalled();
    expect(postEvents).not.toHaveBeenCalled();
    owner = "alice";
    await queue.drain(poster, poster);
    await queue.drain(poster, poster);
    expect(postEpisodeGrade).toHaveBeenCalledTimes(1);
    expect(postEpisodeGrade).toHaveBeenCalledWith(grade);
    expect(postEvents).toHaveBeenCalledTimes(1);
    expect(postEvents).toHaveBeenCalledWith({
      encounters: [
        expect.objectContaining({
          id: grade.actionId,
          surface: target.focus,
          source: "review:episode",
          occurredAtMs: grade.history!.at,
        }),
      ],
    });
    expect(await store.getAll()).toEqual([]);
    expect(doubles.observe).toHaveBeenCalledTimes(1);
    expect(target).toEqual(original);
  },
);
