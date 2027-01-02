// @vitest-environment jsdom
import { reviewShelfResults } from "../reviewShelfResults";
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { episodeCaption, episodeSearch } from "./episodeCaption";
import { useReviewShowOrder } from "./useReviewShowOrder";

it("keeps covers in place when the saved review index arrives", () => {
  const { result, rerender } = renderHook(
    ({ names, query, selected }) => useReviewShowOrder(names, query, selected),
    { initialProps: { names: ["A", "C"], query: "ja", selected: false } },
  );
  rerender({ names: ["C", "B", "A"], query: "ja", selected: false });
  expect(result.current).toEqual(["A", "C", "B"]);
  rerender({ names: [], query: "ja", selected: true });
  rerender({ names: ["B", "C"], query: "ja", selected: false });
  expect(result.current).toEqual(["C", "B"]);
  rerender({ names: ["B", "C"], query: "ja:search", selected: false });
  expect(result.current).toEqual(["B", "C"]);
});

it("labels numbered episodes once and keeps named episodes", () => {
  expect(episodeCaption("海辺", "海辺 S01E01 Episode 1")).toBe(
    "海辺 · Episode 1",
  );
  expect(episodeCaption("海辺", "S02E06 - 雨")).toBe(
    "海辺 · Season 2 · Episode 6 · 雨",
  );
  expect(episodeCaption("海辺", "海辺 S01E03", false)).toBe("Episode 3");
  expect(episodeCaption("海辺", "海辺")).toBe("海辺");
  expect(episodeCaption("海辺", "夜の船")).toBe("海辺 · 夜の船");
});

it("matches the display label and keeps free-form queries intact", () => {
  expect(episodeSearch("Episode 1")?.needle).toBe("1");
  expect(episodeSearch("episode １０")?.needle).toBe("10");
  expect(episodeSearch("Season 2 · Episode 5")?.matches("海辺", "S02E05")).toBe(
    true,
  );
  expect(episodeSearch("S01E03")).toBeUndefined();
  expect(episodeSearch("Episode Zero")).toBeUndefined();
});
it("finds literal and coded episodes by number, across saved pages", () => {
  const saved = (title: string) => ({
    key: title,
    title,
    show: "海辺",
    ready: 3,
    saved: 3,
    nextDue: null,
  });
  const page = (...titles: string[]) => ({
    items: [],
    next: null,
    episodes: titles.map(saved),
  });
  const rows = (query: string) =>
    reviewShelfResults({
      lang: "ja",
      query,
      show: "海辺",
      after: "next",
      episodes: [],
      prior: [page("S02E10", "Episode 10")],
      page: page("海辺 S01E10", "S01E100", "Episode 101"),
    }).rows.map((r) => r.title);
  expect(rows("Episode 10").sort()).toEqual([
    "Episode 10",
    "S02E10",
    "海辺 S01E10",
  ]);
  expect(rows("Season 2 · Episode 10")).toEqual(["S02E10"]);
});
