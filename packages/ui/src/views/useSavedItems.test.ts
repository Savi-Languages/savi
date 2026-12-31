// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { clearPageSnapshots } from "../lib/usePageSnapshot";
import { studyProgress } from "../lib/studyProgress";
import * as review from "../lib/watchReview";
import { useSavedItems } from "./useSavedItems";

const first: review.WatchReviewItem = {
  id: "first",
  lang: "ja",
  episodeId: "episode",
  show: "Show",
  episodeTitle: "Episode",
  lineStartMs: 11,
  lineEndMs: 22,
  lineText: "雨。",
  focus: "雨",
  meaning: "rain",
  reason: "Saved word",
  kind: "learn",
  state: "scheduled",
  bookmarked: true,
  createdAtMs: 1,
  dueAtMs: 2,
  dismissed: false,
};
const second = { ...first, id: "second", lineStartMs: 110, lineEndMs: 220 };
const third = { ...second, id: "third", lineStartMs: 330, lineEndMs: 440 };
const load = () => renderHook(() => useSavedItems("ja", true));
function pending<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
beforeEach(() => {
  api.setToken("dev:saved-list");
  vi.spyOn(studyProgress(), "write").mockImplementation(async (row) => ({
    ...row,
    bookmarked: false,
  }));
});
afterEach(() => {
  cleanup();
  clearPageSnapshots();
  vi.restoreAllMocks();
  api.setToken("");
});

async function refresh() {
  const response = pending<{ items: review.WatchReviewItem[] }>();
  vi.spyOn(review, "watchReviewRequest")
    .mockResolvedValueOnce({ items: [first, second] })
    .mockReturnValueOnce(response.promise)
    .mockRejectedValue(new Error("Offline after removal"));
  const seed = load();
  await waitFor(() =>
    expect(seed.result.current.items).toEqual([first, second]),
  );
  seed.unmount();
  const { result } = load();
  expect(result.current.items).toEqual([first, second]);
  return { result, response };
}

it("removes only the chosen occurrence of a word", async () => {
  const { result, response } = await refresh();
  await act(async () => response.release({ items: [first, second, third] }));
  await act(async () => result.current.remove(first));
  expect(result.current.items).toEqual([second, third]);
});

it("ignores a refresh that predates a removal", async () => {
  const { result, response } = await refresh();
  await act(async () => result.current.remove(first));
  expect(result.current.items).toEqual([second]);
  await act(async () => response.release({ items: [first, second, third] }));
  expect(result.current.failed).toBe(true);
  expect(result.current.items).toEqual([second]);
  vi.mocked(review.watchReviewRequest).mockResolvedValueOnce({
    items: [second, third],
  });
  await act(async () => result.current.setRetry((n) => n + 1));
  expect(result.current.failed).toBe(false);
  expect(result.current.items).toEqual([second, third]);
});

it("keeps new bookmarks when a slow removal completes", async () => {
  const { result, response } = await refresh();
  const write = pending<review.WatchReviewItem>();
  vi.mocked(studyProgress().write).mockReturnValueOnce(write.promise);
  const saving = result.current.remove(first);
  await act(async () => response.release({ items: [first, second, third] }));
  expect(result.current.items).toEqual([first, second, third]);
  await act(async () => {
    write.release({ ...first, bookmarked: false });
    await saving;
  });
  expect(result.current.failed).toBe(true);
  expect(result.current.items).toEqual([second, third]);
});

it("preserves both overlapping removals", async () => {
  const { result, response } = await refresh();
  const other = { ...second, focus: "雪", lineText: "雪。", meaning: "snow" };
  await act(async () => response.release({ items: [first, other, third] }));
  const write = pending<review.WatchReviewItem>();
  vi.mocked(studyProgress().write).mockReturnValueOnce(write.promise);
  const saving = result.current.remove(first);
  await act(async () => result.current.remove(other));
  expect(result.current.items).toEqual([first, third]);
  await act(async () => {
    write.release({ ...first, bookmarked: false });
    await saving;
  });
  expect(result.current.items).toEqual([third]);
});

it("applies a delayed removal to the reopened list", async () => {
  const { result, response } = await refresh();
  await act(async () => response.release({ items: [first, second] }));
  const write = pending<review.WatchReviewItem>();
  vi.mocked(studyProgress().write).mockReturnValueOnce(write.promise);
  const saving = result.current.remove(first);
  cleanup();
  vi.mocked(review.watchReviewRequest).mockResolvedValueOnce({
    items: [first, second, third],
  });
  const opened = load();
  await waitFor(() => expect(opened.result.current.items).toHaveLength(3));
  await act(async () => {
    write.release({ ...first, bookmarked: false });
    await saving;
  });
  expect(opened.result.current.items).toEqual([second, third]);
  opened.unmount();
  const again = load();
  await waitFor(() => expect(again.result.current.failed).toBe(true));
  expect(again.result.current.items).toEqual([second, third]);
});

it("rejects a stale removal after switching accounts", async () => {
  const { result, response } = await refresh();
  const remove = result.current.remove;
  api.setToken("dev:different-reader");
  const changed = vi.spyOn(studyProgress(), "write").mockResolvedValue(first);
  await expect(remove(first)).rejects.toThrow("Account changed");
  expect(changed).not.toHaveBeenCalled();
  await act(async () => response.release({ items: [first, second, third] }));
  expect(result.current.items).toBeUndefined();
});
