import { expect, it } from "vitest";
import { historyTimeline } from "./historyTimeline";
import { historyGroups, sourceType, type Evidence } from "./wordHistory";
import type { WatchReviewItem } from "./watchReview";

const line = {
  id: "recording",
  episodeId: "track",
  lang: "en",
  focus: "bank",
  lineText: "A walk on the bank.",
  lineStartMs: 4000,
  lineEndMs: 7000,
  createdAtMs: 100,
  meaning: "river bank",
  kind: "bookmark",
} as WatchReviewItem;
const book = {
  ...line,
  id: "book",
  episodeId: "reading:book:1",
  createdAtMs: 110,
};
const audio = {
  ...line,
  id: "listening",
  learningKind: "listening",
} as const;
const heard = {
  id: "a",
  kind: "check",
  at: 150,
  itemId: audio.id,
  rating: 1,
  direction: "listening",
} as const;
const read = {
  id: "b",
  kind: "check",
  at: 120,
  itemId: book.id,
  rating: 3,
  direction: "reading",
} as const;

it("clears dated sources while preserving their indices for new checks", () => {
  const lines = [line, book];
  const fresh = { ...read, id: "fresh", at: 200 };
  const { rows, skills } = historyTimeline(
    line,
    lines,
    lines,
    [read, heard, fresh],
    150,
  );
  expect(rows.map((r) => [r.at, r.index])).toEqual([[200, 1]]);
  expect(skills.map((s) => s.count)).toEqual([1, 0]);
  expect(historyTimeline(line, lines, lines, [read, heard], 150).rows).toEqual(
    [],
  );
});

it("resolves a listening child when Saved only returns its parent", () => {
  const check = { ...heard, itemId: line.id + ":listening" };
  const { rows, skills } = historyTimeline(line, [line], [line], [check]);
  expect(rows[0].index).toBe(0);
  expect(skills[1].count).toBe(1);
  const unrelated = { ...check, itemId: "some-other-id:listening" };
  expect(historyTimeline(line, [line], [line], [unrelated]).rows[0].index).toBe(
    -1,
  );
});

it("keeps the same spelling and gloss separate by expression type", () => {
  const pattern = { ...line, id: "pattern", reason: "Grammar pattern" };
  const phrase = { ...line, id: "phrase", reason: "Saved phrase" };
  const items = [line, pattern, phrase];
  expect(historyGroups(items, "bank", "en")).toHaveLength(3);
  const check = { ...read, itemId: phrase.id };
  const { skills } = historyTimeline(line, items, items, [check]);
  expect(skills[0].count).toBe(0);
});

it("links occurrences and separates recall from line checks", () => {
  const repeat = {
    ...line,
    id: "repeat",
    lineStartMs: 9000,
    lineEndMs: 12000,
    createdAtMs: 300,
    kind: "hover",
  } as const;
  const items = [repeat, book, line, audio];
  const lines = historyGroups(items, "bank", "en").flat();
  const recall: Evidence = {
    id: "grade",
    at: 200,
    kind: "rating",
    rating: 3,
    sense: "river",
    direction: "comprehension",
  };
  const { rows, skills } = historyTimeline(line, lines, items, [
    heard,
    read,
    recall,
    read,
    heard,
    { id: "a", kind: "encounter", at: 151 },
    { id: "reply", at: 250, kind: "reply" },
  ]);
  expect(rows.map((row) => [row.at, row.index])).toEqual([
    [300, 0],
    [250, -1],
    [200, -1],
    [150, 2],
    [120, 1],
    [110, 1],
    [100, 2],
  ]);
  expect(rows[0].text).toBe("Looked up");
  expect(rows[2].text).toContain("Comprehension · Remembered");
  expect(skills.map((skill) => [skill.result, skill.count])).toEqual([
    ["Remembered", 1],
    ["Missed", 1],
  ]);
  expect(JSON.stringify(rows)).not.toContain(line.lineText);
});

it("never transfers checks between meanings or guesses a source", () => {
  const other = { ...audio, meaning: "financial institution" };
  const { skills, rows } = historyTimeline(
    line,
    [line, other],
    [line, other],
    [read, heard],
  );
  expect(skills.every((s) => s.count === 0)).toBe(true);
  expect(rows[0].meaning).toBe(other.meaning);
  expect(rows[1].index).toBe(-1);
  expect(rows[1].meaning).toBe("Meaning unconfirmed");
  const unknown = { ...line, meaning: "" };
  const unconfirmed = { ...book, meaning: "" };
  const sources = [unknown, unconfirmed];
  const result = historyTimeline(unknown, sources, sources, [read]);
  expect(result.skills[0].count).toBe(0);
});

it("keeps passive encounters out of both checks and preserves scores", () => {
  const events: Evidence[] = Array.from({ length: 150 }, (_, i) => ({
    id: String(i),
    kind: i % 2 ? "reading" : "listening",
    at: 300 + i,
  }));
  const old = Object.freeze({
    ...line,
    schedule: Object.freeze({
      reviews: 9,
      stability: 13,
      difficulty: 3,
      anchor_ms: 10,
    }),
  });
  const result = historyTimeline(old, [old], [old], events);
  expect(result.skills.map((s) => s.result)).toEqual([
    "No recent check",
    "No recent check",
  ]);
  expect(result.rows).toHaveLength(151);
  expect(old.schedule.reviews).toBe(9);
});

it("labels explicit expressions without splitting a phrase into words", () => {
  expect(sourceType({ ...line, reason: "Saved phrase", focus: "海の鏡" })).toBe(
    "Phrase",
  );
  expect(sourceType({ ...line, reason: "Related expression" })).toBe(
    "Related expression",
  );
  expect(sourceType({ ...line, reason: "Grammar pattern" })).toBe(
    "Grammar pattern",
  );
  expect(sourceType(line)).toBe("Word");
});
