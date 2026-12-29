import { afterEach, expect, it, vi } from "vitest";
import { api, episodeCache, daemonApi } from "./instances";
import { readingReviewItem } from "./readingStudy";
import { ReadingRepository } from "./readingRepository";
import {
  readingSummary,
  emptyReadingProgress,
  type ReadingDocument,
} from "./reading";
import {
  exactSavedLine,
  savedDestination,
  savedPassages,
} from "./savedSources";
import * as review from "./watchReview";
import { studyProgress } from "./studyProgress";
import { historyLine } from "./wordHistory";

const doc: ReadingDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Rain",
  author: "A",
  lang: "ja",
  sentences: [
    { text: "雨。", startMs: 0, endMs: 1000 },
    { text: "雨。", startMs: 4000, endMs: 5000 },
  ],
};
const record = {
  document: doc,
  progress: { ...emptyReadingProgress(), bookmarks: [0, 1, 0] },
  updatedAtMs: 10,
  version: 1,
};
const item = {
  ...readingReviewItem(doc, 1),
  id: "word",
  focus: "雨",
  dismissed: false,
};
afterEach(() => {
  api.setToken("");
  vi.restoreAllMocks();
});

it("keeps repeated passages distinct and finds the exact occurrence", () => {
  const rows = savedPassages(
    [readingSummary(record)],
    new Map([[doc.id, doc]]),
    "雨",
  );
  expect(rows.map((r) => r.index)).toEqual([0, 1]);
  expect(rows[1].label).toContain("0:04");
  expect(exactSavedLine(doc, 1, "雨。", false).encounter.index).toBe(1);
  expect(() => exactSavedLine(doc, 1, "雪。", true)).toThrow();
});

it("rejects deleted sources and reads from another account", async () => {
  api.setToken("dev:late");
  const read = vi
    .spyOn(ReadingRepository.prototype, "cachedDocument")
    .mockResolvedValue(undefined);
  vi.spyOn(ReadingRepository.prototype, "open").mockRejectedValue(
    Error("Gone"),
  );
  await expect(savedDestination(item, false)).rejects.toThrow("Gone");
  read.mockImplementation(async () => {
    api.setToken("dev:other");
    return doc;
  });
  await expect(savedDestination(item, true)).rejects.toThrow("Account");
});

it("keeps scheduling when removing or restoring a save", async () => {
  api.setToken("dev:review");
  const store = studyProgress();
  const row = { ...item, state: "scheduled" as const, bookmarked: true };
  store.confirm(row);
  const requests = vi.spyOn(review, "watchReviewRequest").mockImplementation(
    async <T>(_path?: string, _method?: string, body?: unknown) =>
      ({
        ...row,
        bookmarked: (body as { rating: string }).rating === "save_bookmark",
      }) as T,
  );
  await store.write(row, "remove_bookmark");
  expect(store.status(row)).toMatchObject({ saved: false, learning: true });
  await Promise.all([
    store.write(row, "bookmark"),
    store.write(row, "bookmark"),
  ]);
  expect(store.status(row)).toMatchObject({ saved: true, learning: true });
  expect(requests).toHaveBeenCalledTimes(2);
  expect(
    requests.mock.calls.map((c) => (c[2] as { rating: string }).rating),
  ).toEqual(["remove_bookmark", "save_bookmark"]);
});

it("keeps separate legacy bookmarks across learning rows and accounts", () => {
  api.setToken("dev:legacy");
  const store = studyProgress();
  store.confirm(item);
  store.confirm({
    ...item,
    kind: "learn",
    id: "second",
    state: "scheduled",
    bookmarked: false,
  });
  expect(store.status(item)).toMatchObject({ saved: true, learning: true });
  api.setToken("dev:nobody");
  expect(studyProgress().status(item)).toMatchObject({
    saved: false,
    learning: false,
  });
});

it("reuses an interrupted removal id without clearing knowledge", async () => {
  api.setToken("dev:known");
  const store = studyProgress();
  const row = { ...item, bookmarked: true, feedback: "already_known" as const };
  store.confirm(row);
  const put = vi
    .spyOn(review, "watchReviewRequest")
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ ...row, bookmarked: false });
  await expect(store.write(row, "remove_bookmark")).rejects.toThrow();
  expect(store.status(row).saved).toBe(true);
  await store.write(row, "remove_bookmark");
  expect(put.mock.calls[0][2]).toEqual(put.mock.calls[1][2]);
  expect(store.status(row)).toMatchObject({ known: true, saved: false });
});

it("starts a new removal after a lost reply, refresh and restore", async () => {
  api.setToken("dev:restore");
  const store = studyProgress();
  let row = { ...item, bookmarked: true, state: "scheduled" as const };
  store.confirm(row);
  const applied = new Set<string>();
  vi.spyOn(review, "watchReviewRequest").mockImplementation(
    async <T>(_path?: string, method?: string, body?: unknown) => {
      if (method === "GET") return { items: [row] } as T;
      const { actionId, rating } = body as { actionId: string; rating: string };
      if (!applied.has(actionId)) {
        applied.add(actionId);
        row = { ...row, bookmarked: rating === "save_bookmark" };
        if (applied.size === 1) throw Error("lost reply");
      }
      return row as T;
    },
  );
  await expect(store.write(row, "remove_bookmark")).rejects.toThrow(
    "lost reply",
  );
  await store.refresh(true);
  expect(store.status(row).saved).toBe(false);
  await store.write(row, "bookmark");
  await store.write(row, "remove_bookmark");
  expect(store.status(row)).toMatchObject({ saved: false, learning: true });
  expect(applied.size).toBe(3);
});

it("removes duplicate saves without unscheduling a review", async () => {
  api.setToken("dev:duplicate");
  const store = studyProgress();
  const rows = [
    {
      ...item,
      id: "learn",
      kind: "learn" as const,
      state: "scheduled" as const,
    },
    { ...item, id: "mark", bookmarked: true },
    { ...item, id: "another", lineStartMs: 8000, bookmarked: true },
  ];
  for (const row of rows) store.confirm(row);
  const put = vi.spyOn(review, "watchReviewRequest").mockImplementation(
    async <T>(path?: string) =>
      ({
        ...rows.find((r) => "/" + r.id === path),
        bookmarked: false,
      }) as T,
  );
  await store.write({ ...item, id: "" }, "remove_bookmark");
  expect(put.mock.calls.map((c) => c[0]).sort()).toEqual(["/learn", "/mark"]);
  expect(store.status(item)).toMatchObject({ saved: false, learning: true });
  expect(store.status(rows[2]).saved).toBe(true);
});

it("recognizes a known word's save outside active reviews", async () => {
  api.setToken("dev:filtered");
  const store = studyProgress();
  const row = {
    ...item,
    kind: "learn" as const,
    state: "scheduled" as const,
    bookmarked: true,
    learningPoint: { id: "term", term: "雨", meaning: "rain", forms: ["雨"] },
  };
  const request = vi
    .spyOn(review, "watchReviewRequest")
    .mockImplementation(async <T>(path?: string, method?: string) => {
      if (method === "PUT") return { ...row, bookmarked: false } as T;
      return { items: path === "?saved=true" ? [row] : [] } as T;
    });
  await store.refresh(true);
  expect(store.status(row)).toMatchObject({ saved: true, learning: false });
  await store.write({ ...item, id: "" }, "remove_bookmark");
  expect(request.mock.calls.at(-1)?.[0]).toBe("/word");
  expect(store.status(row)).toMatchObject({ saved: false, learning: false });
});

it("keeps known saves during a partial outage until a fresh list", async () => {
  api.setToken("dev:interruption");
  const store = studyProgress();
  const row = { ...item, bookmarked: true };
  let phase = "loaded";
  vi.spyOn(review, "watchReviewRequest").mockImplementation(
    async <T>(path?: string) => {
      if (path !== "?saved=true") return { items: [] } as T;
      if (phase === "offline") throw Error("offline");
      return { items: phase === "loaded" ? [row] : [] } as T;
    },
  );
  await store.refresh(true);
  expect(store.status(item).saved).toBe(true);
  phase = "offline";
  await store.refresh(true);
  expect(store.status(item).saved).toBe(true);
  phase = "removed";
  await store.refresh(true);
  expect(store.status(item).saved).toBe(false);
});

it("keeps the phrase label when the same target is in review", async () => {
  api.setToken("dev:phrase");
  const store = studyProgress();
  const phrase = { ...item, focus: "雨が止んだ", reason: "Saved phrase" };
  const active = {
    ...phrase,
    kind: "learn" as const,
    state: "scheduled" as const,
    reason: "Study",
    id: "learn",
    bookmarked: false,
  };
  store.confirm(active);
  const requests = vi
    .spyOn(review, "watchReviewRequest")
    .mockImplementation(
      async <T>(_path?: string, method?: string, body?: unknown) => {
        if (method === "POST")
          return { ...(body as typeof phrase), id: "phrase" } as T;
        return { ...active, bookmarked: true } as T;
      },
    );
  const saved = await store.write(phrase, "bookmark");
  expect(saved).toMatchObject({ reason: "Saved phrase", bookmarked: true });
  expect(store.status(phrase)).toMatchObject({ learning: true, saved: true });
  await store.write(phrase, "bookmark");
  expect(requests).toHaveBeenCalledTimes(1);
});

it("rejects a stale save reply after switching accounts", async () => {
  api.setToken("dev:from");
  const store = studyProgress();
  store.confirm({ ...item, bookmarked: true });
  vi.spyOn(review, "watchReviewRequest").mockImplementation(async <T>() => {
    api.setToken("dev:to");
    return { ...item, bookmarked: false } as T;
  });
  await expect(store.write(item, "remove_bookmark")).rejects.toThrow("Account");
  expect(studyProgress().status(item).saved).toBe(false);
  expect(store.status(item).saved).toBe(true);
});

it("opens the exact repeated cue from a browser download", async () => {
  api.setToken("dev:saved");
  const sidecar = {
    title: "Rain",
    source: "local",
    lang: "ja",
    spans: [],
    lines: [0, 4000].map((startMs, index) => ({
      index,
      startMs,
      endMs: startMs + 1000,
      sourceStartMs: startMs + 100,
      text: "雨。",
    })),
  };
  vi.spyOn(episodeCache, "listDownloadedSummaries").mockResolvedValue([
    {
      id: "ep",
      captureId: "capture",
      title: "Rain",
      lang: "ja",
      lineCount: 2,
      durationMs: 5000,
      takeCount: 1,
    },
  ]);
  vi.spyOn(episodeCache, "saved").mockImplementation(async (_id, kind) =>
    kind === "sidecar" ? Response.json(sidecar) : new Response("local audio"),
  );
  const read = vi
    .spyOn(daemonApi, "getEpisodes")
    .mockRejectedValue(Error("offline"));
  vi.spyOn(ReadingRepository.prototype, "add").mockImplementation(
    async (document) => ({
      record: { ...record, document },
      pending: true,
    }),
  );
  const second = {
    ...item,
    episodeId: "capture",
    lineStartMs: 4100,
    lineText: "雨。",
  };
  expect(await historyLine(second)).toBe(true);
  const route = await savedDestination(second, true);
  expect(route.encounter.index).toBe(1);
  expect(await route.encounter.download?.audio.text()).toBe("local audio");
  expect(read).not.toHaveBeenCalled();
  expect(await historyLine({ ...second, lineText: "雪。" })).toBe(false);
});
