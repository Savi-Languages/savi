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
  const route = await savedDestination(
    { ...item, episodeId: "capture", lineStartMs: 4100, lineText: "雨。" },
    true,
  );
  expect(route.encounter.index).toBe(1);
  expect(await route.encounter.download?.audio.text()).toBe("local audio");
  expect(read).not.toHaveBeenCalled();
});
