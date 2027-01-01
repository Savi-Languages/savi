// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, queue } from "./instances";
import { evidenceReader } from "./localEvidence";
import {
  episodeContact,
  passageWords,
  usePassageContact,
} from "./vocabularyEvidence";
import { studyVocabulary } from "./vocabularySetup";
import type { ReadingDocument } from "./reading";
import type { WordListRow } from "./types";

afterEach(() => {
  cleanup();
  api.setToken("");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("combines imports and mature words without mutating input", async () => {
  const buckets = { 日本語: "known", 仕事: "word_box", 今日: "new" } as const;
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({ buckets });
  vi.spyOn(api, "wordsList").mockResolvedValue({
    total: 1,
    offset: 0,
    generatedAt: 1,
    limit: 200,
    words: [{ lemma: "仕事", bucket: "known" } as WordListRow],
  });
  const { buckets: effective } = await studyVocabulary(
    new AbortController().signal,
  );
  expect(effective).toEqual({ ...buckets, 仕事: "known" });
  expect(buckets.仕事).toBe("word_box");
});

it("keeps only distinct eligible word surfaces", () => {
  expect(
    passageWords("雨", [
      { text: "駅", reportable: true },
      { text: "私", reportable: false },
      { text: "山", lemma: "山" },
      { text: "山", lemma: "山" },
      { text: "。" },
    ]),
  ).toEqual(["山", "駅"]);
});

it("dates a positive check and retains the weak weight for hard", () => {
  api.setToken("dev:recall");
  vi.spyOn(queue, "enqueue").mockRejectedValue(Error("offline"));
  const item = { lang: "ja", focus: "海辺", learningKind: "listening" };
  const read = () => evidenceReader()("海辺")?.listening;
  episodeContact("recall", item, "episode_good", "a", "listening", 10);
  expect(read()?.lastHitAt).toBe(10);
  expect(read()?.hint).toBe(0.4);
  expect(read()?.test).toBe(0);
  episodeContact("recall", item, "episode_hard", "b", "listening", 11);
  expect(read()?.lastHitAt).toBeUndefined();
  expect(read()?.hint).toBeCloseTo(0.8);
  episodeContact("recall", item, "easy", "c", "listening", 12);
  expect(read()?.lastHitAt).toBe(12);
  episodeContact("recall", item, "again", "d", "listening", 13);
  expect(read()?.lastHitAt).toBeUndefined();
});

it("a sentence grade only logs a contact for its focus", () => {
  api.setToken("dev:one");
  const push = vi.spyOn(queue, "enqueue").mockRejectedValue(Error("offline"));
  const item = { lang: "ja", focus: "電車" };
  episodeContact("two", item, "again", "a");
  episodeContact("one", item, "already_known", "b");
  episodeContact("one", { ...item, focus: "" }, "good", "c");
  episodeContact("one", item, "episode_good", "d");
  expect(push).toHaveBeenCalledOnce();
  expect(push.mock.calls[0][1]).toMatchObject({
    account: "one",
    encounters: [{ id: "d", surface: "電車", source: "review:episode" }],
  });
});

it("ignores fast scrolling, dialogs and account changes", () => {
  vi.useFakeTimers();
  api.setToken("dev:one");
  const push = vi.spyOn(queue, "enqueue").mockRejectedValue(Error("full"));
  const root = { current: document.createElement("div") };
  root.current.innerHTML = '<div data-sentence="0"></div>';
  for (const el of [root.current, root.current.firstElementChild!])
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 100, 100),
    );
  const doc = {
    id: "id",
    lang: "ja",
    sentences: [{ text: "学校に行く。" }],
  } as ReadingDocument;
  const { rerender } = renderHook(
    (blocked: boolean) =>
      usePassageContact(root, doc, 0, undefined, false, blocked),
    { initialProps: false },
  );
  act(() => vi.advanceTimersByTime(1600));
  rerender(true);
  act(() => vi.advanceTimersByTime(2500));
  expect(push).not.toHaveBeenCalled();
  rerender(false);
  act(() => vi.advanceTimersByTime(2500));
  expect(push).toHaveBeenCalledOnce();
  expect(JSON.stringify(push.mock.calls)).not.toContain("学校に行く。");
  root.current.dispatchEvent(new Event("scroll"));
  act(() => vi.advanceTimersByTime(2500));
  expect(push).toHaveBeenCalledOnce();
  const second = { ...doc, id: "next" };
  renderHook(() => usePassageContact(root, second, 0, undefined, false, false));
  api.setToken("dev:two");
  act(() => vi.advanceTimersByTime(2500));
  expect(push).toHaveBeenCalledOnce();
});
