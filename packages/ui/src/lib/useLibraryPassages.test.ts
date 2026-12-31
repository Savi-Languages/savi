// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { useLibraryPassages } from "./useLibraryPassages";
import { useReadingSummaries } from "./useReadingSummaries";
import { ReadingRepository } from "./readingRepository";
import { IndexedReadingCache } from "./reading/cache";
import type { WatchReviewItem } from "./watchReview";
import { bumpLibrary } from "./libraryRevision";
import { notifyKnowledgeChanged } from "./knowledgeChanges";
import { clearPageSnapshots } from "./usePageSnapshot";
import { indexPassage } from "./transcriptSearch";
import * as search from "./libraryPassages";
import * as vocabulary from "./knownVocabulary";
import type { ReadingSummary } from "./reading";

afterEach(() => {
  cleanup();
  clearPageSnapshots();
  vi.restoreAllMocks();
  api.setToken("");
});

it("uses the active profile's vocabulary for filtering", async () => {
  const books: ReadingSummary[] = [];
  const line = indexPassage({ text: "雨と雪" }, 0, "ja", [
    { text: "雨", lemma: "雨" },
    { text: "と", reportable: false },
    { text: "雪", lemma: "雪" },
  ]);
  vi.spyOn(search, "localPassages").mockResolvedValue({
    sources: [
      {
        id: "qa",
        title: "QA",
        known: new Set(["雨"]),
        lines: [line],
      },
    ],
    incomplete: false,
    meanings: new Map(),
  });
  vi.spyOn(vocabulary, "refreshKnownVocabulary").mockResolvedValue();
  let entries: Record<string, "known" | "word_box"> | undefined = {
    雨: "known",
  };
  vi.spyOn(vocabulary, "searchVocabulary").mockImplementation(() => entries);
  const useResults = () =>
    useLibraryPassages("ja", books, undefined, "雪", true, true);
  api.setToken("dev:QA-A");
  const first = renderHook(useResults);
  await waitFor(() => expect(first.result.current.results).toHaveLength(1));
  act(() => {
    entries = { 雨: "known", 雪: "known" };
    notifyKnowledgeChanged();
  });
  await waitFor(() => expect(first.result.current.pending).toBe(false));
  expect(first.result.current.results).toHaveLength(0);
  first.unmount();
  api.setToken("dev:QA-B");
  entries = {};
  const second = renderHook(useResults);
  await waitFor(() => expect(second.result.current.pending).toBe(false));
  expect(second.result.current.results).toHaveLength(0);
  act(() => {
    entries = undefined;
    notifyKnowledgeChanged();
  });
  await waitFor(() => expect(second.result.current.pending).toBe(false));
  expect(second.result.current.classified).toBe(false);
  expect(second.result.current.results).toHaveLength(0);
  act(() => {
    entries = { 雪: "known", 雨: "word_box" };
    notifyKnowledgeChanged();
  });
  await waitFor(() => expect(second.result.current.results).toHaveLength(1));
});

it("keeps Spanish knowledge scoped offline across learners", async () => {
  const books: ReadingSummary[] = [];
  const line = indexPassage({ text: "Fui ayer" }, 0, "es", [
    { text: "Fui", lemma: "ir" },
    { text: " ", reportable: false },
    { text: "ayer", lemma: "ayer" },
  ]);
  vi.spyOn(search, "localPassages").mockResolvedValue({
    sources: [
      { id: "es", title: "QA", known: new Set(["ayer"]), lines: [line] },
    ],
    incomplete: false,
    meanings: new Map(),
  });
  const request = vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { ayer: "known", ir: "new" },
  });
  const useResults = (enabled = true) =>
    useLibraryPassages("es", books, undefined, "Fui", true, enabled);
  api.setToken("dev:QA-Spanish-A");
  const a = renderHook((enabled: boolean) => useResults(enabled), {
    initialProps: false,
  });
  await waitFor(() => expect(a.result.current.results).toHaveLength(1));
  expect(request).not.toHaveBeenCalled();
  a.rerender(true);
  await waitFor(() => expect(a.result.current.results).toHaveLength(1));
  expect(request).toHaveBeenCalledWith("es");
  a.unmount();
  api.setToken("dev:QA-Spanish-B");
  request.mockResolvedValue({ buckets: { ayer: "known", ir: "known" } });
  const b = renderHook(() => useResults());
  await waitFor(() => expect(b.result.current.classified).toBe(true));
  expect(b.result.current.results).toHaveLength(0);
  request.mockResolvedValue({ buckets: { ayer: "known", ir: "word_box" } });
  act(() => notifyKnowledgeChanged());
  await waitFor(() => expect(b.result.current.results).toHaveLength(1));
  request.mockResolvedValue({ buckets: {} });
  act(() => notifyKnowledgeChanged());
  await waitFor(() => expect(b.result.current.pending).toBe(false));
  await waitFor(() => expect(b.result.current.results).toHaveLength(0));
  b.unmount();
  request.mockRejectedValue(Error("offline"));
  api.setToken("dev:QA-Spanish-C");
  const c = renderHook(() => useResults());
  await waitFor(() => expect(c.result.current.pending).toBe(false));
  expect(c.result.current.classified).toBe(false);
  expect(c.result.current.results).toHaveLength(0);
  c.unmount();
  api.setToken("dev:QA-Spanish-A");
  const offline = renderHook(() => useResults());
  await waitFor(() => expect(offline.result.current.results).toHaveLength(1));
  expect(vocabulary.searchVocabulary("fr")).toBeUndefined();
});

it("matches kana in the active learner's saved Words offline", async () => {
  api.setToken("dev:QA-kana");
  const items = [{ focus: "雨" }] as WatchReviewItem[];
  const rows = [
    {
      key: JSON.stringify(["ja-JP", "雨"]),
      value: {
        term: "雨",
        lang: "ja",
        entries: [{ readings: ["あめ"], senses: [] }],
      },
    },
    {
      key: JSON.stringify(["zh", "雨"]),
      value: {
        term: "雨",
        lang: "zh",
        entries: [{ readings: ["yu"], senses: [] }],
      },
    },
  ];
  const read = vi.spyOn(IndexedReadingCache.prototype, "get");
  read.mockResolvedValue(rows);
  const hook = renderHook(
    (query: string) =>
      useLibraryPassages("ja", undefined, items, query, false, false),
    { initialProps: "アメ" },
  );
  await waitFor(() =>
    expect(hook.result.current.matchesReading("雨")).toBe(true),
  );
  hook.rerender("yu");
  expect(hook.result.current.matchesReading("雨")).toBe(false);
  read.mockResolvedValue([]);
  hook.rerender("アメ");
  act(() => bumpLibrary());
  await waitFor(() =>
    expect(hook.result.current.matchesReading("雨")).toBe(false),
  );
});

it("refreshes the open catalog after an import and a deletion", async () => {
  api.setToken("dev:QA-library");
  let titles = ["original"];
  vi.spyOn(ReadingRepository.prototype, "list").mockImplementation(
    async () => ({
      books: titles.map((id) => ({ id }) as ReadingSummary),
      pending: 0,
      candidates: [],
      offline: true,
    }),
  );
  const { result } = renderHook(useReadingSummaries);
  await waitFor(() => expect(result.current.books?.[0].id).toBe("original"));
  act(() => {
    titles = ["edited", "new"];
    bumpLibrary();
  });
  await waitFor(() =>
    expect(result.current.books?.map((b) => b.id)).toEqual(titles),
  );
  act(() => {
    titles = [];
    bumpLibrary();
  });
  await waitFor(() => expect(result.current.books).toEqual([]));
});
