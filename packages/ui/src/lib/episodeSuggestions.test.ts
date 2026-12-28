import frequency from "../../../../crates/savi-core/data/frequency-ja.txt?raw";
import { expect, it } from "vitest";
import { episodeSuggestions } from "./episodeSuggestions";
import { updateEvidence } from "./wordKnowledge";
import { prompts, type Placement } from "./placement";

function cue(text: string, index: number) {
  return {
    text,
    index,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    sourceStartMs: index * 2000,
  };
}

it("uses distinct moments, ignoring speaker labels and existing words", () => {
  const lines = [
    "（田中）仕事と学校",
    "旅行、電話",
    "旅行、電話",
    "旅行です",
    "時間",
  ].map(cue);
  const picks = episodeSuggestions(lines, {
    buckets: { 仕事: "known", 学校: "word_box", 時間: "known" },
  });
  expect(picks.map((p) => p.word)).toEqual(["旅行", "電話"]);
  expect(picks[0]).toMatchObject({ index: 3, count: 2 });
});

it("caps new suggestions at ten and never invents missing timing", () => {
  const lines =
    "旅行 学校 時間 社会 日本 家族 電話 仕事 予定 勉強 昼食 食事 交通"
      .split(" ")
      .map(cue);
  lines[0].sourceStartMs = -1;
  const picks = episodeSuggestions(lines, { buckets: {} });
  expect(picks).toHaveLength(10);
  expect(picks.some((p) => p.index === 0)).toBe(false);
});

it("filters speaker names, counters and sounds even on repeated lines", () => {
  const lines = [
    "（田中(たなか)）フフフ",
    "鱗滝 炭治郎 田中",
    "錆兎 ギヤアア 鬼殺隊",
    "田中が七日間 旅行する",
    "フフフ 旅行中です",
    "学校",
    "仕事",
  ].map(cue);
  lines[5].startMs = NaN;
  lines[6].endMs = Infinity;
  const words = episodeSuggestions(lines, { buckets: {} }).map((p) => p.word);
  expect(words).toEqual(["旅行"]);
});

it("uses actual listening across shows without recycling known words", () => {
  const lines = ["学校", "食事"].map(cue);
  const now = Date.now();
  const listening = {
    ...updateEvidence(undefined, "exposure", now),
    episodes: [1, 2, 3],
    shows: [5, 6],
  };
  const profile = {
    read: (word: string) => (word === "食事" ? { listening } : undefined),
    now,
  };
  const picks = episodeSuggestions(lines, { buckets: {} }, [], profile);
  expect(picks.map((p) => p.word)).toEqual(["食事", "学校"]);
  for (const state of ["known", "word_box"] as const) {
    const filtered = episodeSuggestions(
      lines,
      { buckets: { 食事: state } },
      [],
      profile,
    );
    expect(filtered.map((p) => p.word)).toEqual(["学校"]);
  }
});

it("offers harder material after placement without editing state", () => {
  const lines = ["学校", "食事"].map(cue);
  const placement: Placement = {
    version: 1,
    at: 1,
    answers: prompts.slice(0, 12).map(({ word }) => ({ word, result: "hit" })),
  };
  const buckets = {};
  const result = episodeSuggestions(lines, { buckets }, [], {
    read: () => undefined,
    placement,
    now: Date.now(),
  });
  expect(result[0].word).toBe("食事");
  expect(buckets).toEqual({});
});

it("shifts the priority band without promoting unconfirmed words", () => {
  const lines = ["学校", "食事"].map(cue);
  const buckets: Record<string, "known"> = {};
  expect(episodeSuggestions(lines, { buckets })[0].word).toBe("学校");
  for (const word of frequency.split(/\r?\n/).slice(0, 800)) {
    if (word !== "学校") buckets[word] = "known";
  }
  expect(
    episodeSuggestions(lines, { buckets }).map((item) => item.word),
  ).toEqual(["食事", "学校"]);
  expect(buckets["学校"]).toBeUndefined();
});

it("finds uncommon forms without splitting a known compound", () => {
  const lines = ["心肺機能、蝶番", "心肺 機能"].map(cue);
  const picks = episodeSuggestions(
    lines,
    { buckets: { 心肺機能: "known", 機能: "word_box" } },
    ["心肺", "心肺機能", "蝶番"].sort(),
  );
  expect(picks.map((p) => p.word)).toContain("蝶番");
  expect(picks.find((p) => p.word === "心肺")?.index).toBe(1);
  expect(picks.some((p) => ["心肺機能", "機能"].includes(p.word))).toBe(false);
});

it("stops at the requested number of unseen words in passage order", () => {
  const lines = ["仕事", "学校", "旅行", "電話", "電話", "時間"].map(cue);
  const result = episodeSuggestions(
    lines,
    { buckets: { 仕事: "known", 学校: "word_box" } },
    [],
    { now: Date.now(), read: () => undefined, passageLimit: 2 },
  );
  expect(result.map((p) => [p.word, p.index, p.count])).toEqual([
    ["旅行", 2, 1],
    ["電話", 3, 1],
  ]);
});

it(
  "resumes at the last successful cue and " +
    "excludes previous cards before filling the batch",
  () => {
    const lines = ["仕事", "旅行 学校", "旅行", "電話", "食事"].map(cue);
    const profile = {
      now: 1,
      read: () => undefined,
      passageLimit: 2,
      startIndex: 1,
      exclude: new Set(["旅行"]),
    };
    expect(
      episodeSuggestions(lines, { buckets: {} }, [], profile).map(
        (p) => p.word,
      ),
    ).toEqual(["学校", "電話"]);
  },
);
