import { describe, expect, it } from "vitest";
import { composeToday, repeatTodayWord, removeTodayTarget, todayEpisodes, wordReviewKey } from "./todayReview";
import type { LibraryEpisode } from "./driveLibrary";
import type { ReviewCard } from "./types";
import type { WatchReviewItem } from "./watchReview";

export const word: ReviewCard = {
  lemma: "帰る", direction: "comprehension", urgency: 1, exploration: false,
  senses: [{ senseKey: "home", gloss: "go home", generated: false, urgency: 1, retrievability: .5 }],
  context: { surface: "帰ら", source: "watch:netflix:1:1000", atMs: 1 },
};
export const moment: WatchReviewItem = {
  id: "saved-1", lang: "ja", episodeId: "netflix:1", show: "Example", episodeTitle: "Episode 1",
  lineStartMs: 1000, lineEndMs: 2000, lineText: "著しく変わった", focus: "著しい", meaning: "remarkable",
  kind: "learn", reason: "saved", state: "scheduled", createdAtMs: 1, dueAtMs: 10, dismissed: false,
};

describe("Today composition", () => {
  it("excludes known targets in both word directions and vocabulary episodes, retaining listening", () => {
    const items = [{ ...moment, focus: word.lemma }, { ...moment, id: "listen", focus: word.lemma, learningKind: "listening" as const }];
    const result = composeToday([word, { ...word, direction: "production" }], items,
      { lang: "ja", now: 100, limit: 20, knownWords: new Set([word.lemma]) });
    expect(result.map(p => p.id)).toEqual(["episode:listen"]);
  });
  it("removes all future senses and relearning of a known word without changing earlier history", () => {
    const prompts = composeToday([{ ...word, senses: [...word.senses, { ...word.senses[0], senseKey: "return" }] }], [], { lang: "ja", now: 100, limit: 20 });
    const repeated = repeatTodayWord(prompts, 0, 1);
    const result = removeTodayTarget(repeated, 1);
    expect(result).toEqual(repeated.slice(0, 2));
    expect(result[0]).toBe(repeated[0]);
  });
  it("combines original owners without changing, admitting, or merging histories", () => {
    const items = [
      moment,
      { ...moment, id: "future", dueAtMs: 101 },
      { ...moment, id: "bookmark", state: "bookmark" as const },
      { ...moment, id: "candidate", state: "candidate" as const },
      { ...moment, id: "known", focus: "別", feedback: "already_known" as const },
      { ...moment, id: "dismissed", dismissed: true },
      { ...moment, id: "spanish", lang: "es" },
    ];
    const before = JSON.stringify({ items, word });
    const result = composeToday([word], items, { lang: "ja", now: 100, limit: 20 });
    expect(result.map(item => item.owner)).toEqual(["episode", "word"]);
    expect(result[0]).toMatchObject({ item: moment });
    expect(result[1]).toMatchObject({ card: word, sense: word.senses[0] });
    expect(JSON.stringify({ items, word })).toBe(before);
  });

  it("keeps distinct senses and directions and deduplicates only identical source identities", () => {
    const second = { ...word, senses: [...word.senses, { ...word.senses[0], senseKey: "return", gloss: "return" }] };
    const result = composeToday([second, word, { ...word, lemma: "戻る", direction: "production" }], [moment, moment],
      { lang: "ja", now: 100, limit: 20 });
    expect(result).toHaveLength(4);
    expect(new Set(result.map(item => item.id)).size).toBe(4);
  });

  it("filters both sources by episode and selects the matching word context", () => {
    const card = { ...word, contexts: [
      { surface: "帰る", source: "episode:other:line:0", atMs: 1 }, word.context!,
    ] };
    const result = composeToday([card], [moment, { ...moment, id: "other", episodeId: "other" }],
      { lang: "ja", now: 100, limit: 20, episodeId: "netflix:1" });
    expect(result).toHaveLength(2);
    expect(result.find(item => item.owner === "word")).toMatchObject({ context: word.context });
    expect(todayEpisodes([card], [moment], "ja")).toContainEqual({ id: "netflix:1", label: "Example · Episode 1" });
  });

  it("keeps successful pending word writes out of a fresh queue and respects the limit", () => {
    const pending = new Set([wordReviewKey("ja", word.lemma, word.direction, "home")]);
    expect(composeToday([word], [moment], { lang: "ja", now: 100, limit: 20, pendingWords: pending }))
      .toMatchObject([{ owner: "episode" }]);
    expect(composeToday([word], [moment], { lang: "ja", now: 100, limit: 1 })).toHaveLength(1);
  });

  it("defers matching targets across owners without grading the deferred history", () => {
    const other = { ...word, lemma: "秩序" };
    const result = composeToday([word, other], [{ ...moment, focus: "帰る" }], { lang: "ja", now: 100, limit: 20 });
    expect(result.map(item => item.target)).toEqual(["帰る", "秩序"]);
  });
  it("does not let known listening or precise learning points hide a legacy vocabulary item", () => {
    const known = { ...moment, feedback: "already_known" as const };
    const result = composeToday([], [
      moment,
      { ...known, id: "known-listening", learningKind: "listening" },
      { ...known, id: "known-point", learningPoint: { id: "point", term: "帰る", meaning: "return", forms: [] } },
    ], { lang: "ja", now: 100, limit: 20 });
    expect(result).toMatchObject([{ item: { id: moment.id } }]);
    expect(result).toHaveLength(1);
  });
  it("keeps comprehension sense grades together after one recall", () => {
    const senses = [...word.senses, { ...word.senses[0], senseKey: "return", gloss: "return" }];
    const result = composeToday([{ ...word, senses }, { ...word, lemma: "別" }], [moment],
      { lang: "ja", now: 100, limit: 20 });
    const index = result.findIndex(p => p.owner === "word" && p.target === word.lemma);
    expect(result[index]).toMatchObject({ continueRevealed: false, recallSenses: senses });
    expect(result[index + 1]).toMatchObject({ continueRevealed: true, sense: senses[1] });
    const repeated = repeatTodayWord(result, index, 1);
    expect(repeated.at(-1)).toMatchObject({ sense: senses[0], continueRevealed: false });
    const merged = repeatTodayWord(repeated, index + 1, 1);
    expect(merged.slice(-2)).toMatchObject([
      { sense: senses[0], continueRevealed: false, recallSenses: senses },
      { sense: senses[1], continueRevealed: true, recallSenses: senses },
    ]);
  });
  it("retains the exploration share when a large batch is shortened", () => {
    const cards = Array.from({ length: 100 }, (_, i) => ({ ...word, lemma: `word${i}`, exploration: i >= 90 }));
    const result = composeToday(cards, [], { lang: "ja", now: 100, limit: 20 });
    expect(result).toHaveLength(20);
    expect(result.filter(p => p.owner === "word" && p.card.exploration)).toHaveLength(2);
  });
  it("matches library, platform, and capture aliases without changing history identities", () => {
    const library = [{ id: "show/ep1", captureId: "netflix_1" }] as LibraryEpisode[];
    const cards = [word, { ...word, lemma: "別", context: { source: "episode:show/ep1:line:0", surface: "別", atMs: 1 } }];
    const item = { ...moment, episodeId: "netflix_1" };
    const result = composeToday(cards, [item], { lang: "ja", now: 100, limit: 20, episodeId: "show/ep1", library });
    expect(result).toHaveLength(3);
    expect(todayEpisodes(cards, [item], "ja", library)).toHaveLength(1);
    expect(result.find(p => p.owner === "episode")).toMatchObject({ item: { id: moment.id, episodeId: "netflix_1" } });
  });
});
