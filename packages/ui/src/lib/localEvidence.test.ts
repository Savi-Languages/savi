// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { learnerKey, observe, evidenceReader } from "./localEvidence";
import { personalPractice, relevance } from "./personalPractice";
import type { ReviewCard } from "./types";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  api.setToken("");
});
it("isolates accounts, including a cached read and an in-flight write", () => {
  api.setToken("dev:one");
  const a = learnerKey();
  observe(a, ["学校"], "reading", "good");
  const reader = evidenceReader();
  expect(reader("学校")?.reading?.hit).toBe(1);
  api.setToken("dev:two");
  observe(a, ["学校"], "listening", "again");
  expect(reader("学校")).toBeUndefined();
  expect(evidenceReader()("学校")).toBeUndefined();
  api.setToken("dev:one");
  expect(evidenceReader()("学校")?.listening).toBeUndefined();
});

it("ignores damaged evidence and lets a fresh answer replace it", () => {
  api.setToken("dev:one");
  observe(learnerKey(), ["学校"], "reading", "good");
  const key = Object.keys(localStorage).find((k) =>
    k.startsWith("savi:skills:"),
  )!;
  localStorage.setItem(
    key,
    JSON.stringify([["学校", { reading: { hit: null } }]]),
  );
  expect(evidenceReader()("学校")).toBeUndefined();
  observe(learnerKey(), ["学校"], "reading", "again");
  expect(evidenceReader()("学校")?.reading?.miss).toBe(1);
});

it("counts distinct sources once without storing the source titles", () => {
  api.setToken("dev:one");
  const owner = learnerKey();
  const now = Date.now();
  function play(id: string) {
    observe(owner, ["食事"], "listening", "exposure", now, "", { id });
    return evidenceReader()("食事");
  }
  const first = play("First Show/S01E01");
  expect(play("First Show/S01E01")).toEqual(first);
  const second = play("First Show/S01E02");
  const third = play("Second Show/S01E02");
  expect(third?.listening?.hint).toBe(first?.listening?.hint);
  expect(relevance(second, now)).toBeGreaterThan(relevance(first, now));
  expect(relevance(third, now)).toBeGreaterThan(relevance(second, now));
  expect(relevance(third, now + 60 * 86400000)).toBe(relevance(third, now) / 2);
  expect(JSON.stringify(localStorage)).not.toContain("First Show");
  const card = (
    lemma: string,
    urgency: number,
    exploration = false,
  ): ReviewCard => ({
    lemma,
    urgency,
    exploration,
    senses: [],
    direction: "comprehension",
  });
  const cards = [
    card("大事", 2),
    card("仕事", 1.05),
    card("今日", 0.2, true),
    card("食事", 1),
  ];
  expect(personalPractice(cards, evidenceReader(), now)).toEqual([
    cards[0],
    cards[3],
    cards[2],
    cards[1],
  ]);
  api.setToken("dev:two");
  expect(personalPractice(cards, evidenceReader(), now)).toBe(cards);
});

it("continues studying if local storage is disabled", () => {
  api.setToken("dev:one");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error();
  });
  expect(() =>
    observe(learnerKey(), ["旅行"], "listening", "exposure"),
  ).not.toThrow();
  expect(evidenceReader()("旅行")).toBeUndefined();
});
