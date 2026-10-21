import { describe, expect, it } from "vitest";
import { composeToday, repeatTodayWord, removeTodayTarget, todayEpisodes, todayShows, wordReviewKey } from "./todayReview";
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
  it("lists library episodes even when none are in the current review batch", () => {
    const library = [{ id: "Example/S01E02", title: "S01E02 Episode 2", show: "Example", lang: "ja" }] as LibraryEpisode[];
    expect(todayEpisodes([], [], "ja", library).map(e => e.id)).toEqual(["Example/S01E02"]);
  });
  it("groups the full library by show, resolves aliases and sorts episodes naturally", () => {
    const library = [
      { id: "Example/S01E10", title: "S01E10 Episode 10", show: "Example", showId: "series-1", lang: "ja" },
      { id: "Example/S01E2", title: "S01E2 Episode 2", captureId: "netflix_1", lang: "ja" },
      { id: "restored", title: "S02E01", show: "Example", lang: null },
      { id: "Film", title: "A film", lang: "ja" },
      { id: "Spanish/S01E01", title: "S01E01", lang: "es" },
    ] as LibraryEpisode[];
    const groups = todayShows([word], [{ ...moment, show: "Old show name" }], "ja", library);
    expect(groups.map(g => g.label)).toEqual(["A film", "Example"]);
    expect(groups[1].episodes).toMatchObject([
      { sourceIds: ["Example/S01E2"], label: "S01E2" }, { sourceIds: ["Example/S01E10"], label: "S01E10" }, { sourceIds: ["restored"], label: "S02E01" },
    ]);
  });
  it("retains unmatched saved sources with useful labels", () => {
    const groups = todayShows([word], [{ ...moment, episodeId: "saved-only" }], "ja");
    expect(groups).toContainEqual({ id: "other-sources", label: "Other sources", episodes: [{ id: "netflix:1", label: "Netflix recording 1" }] });
    expect(groups.find(g => g.label === "Example")?.episodes).toEqual([{ id: "saved-only", label: "Episode 1" }]);
    const unrelated = todayShows([], [
      { ...moment, episodeId: "unknown-a", show: "", episodeTitle: "S01E01" },
      { ...moment, episodeId: "unknown-b", show: "", episodeTitle: "S01E01" },
    ], "ja");
    expect(unrelated[0].episodes.map(ep => ep.id)).toEqual(["unknown-a", "unknown-b"]);
  });
  it("offers one numbered episode across multiple recordings without merging their histories", () => {
    const library = ["netflix_1", "netflix_2"].map((captureId, index) => ({ id: "Show/S01E01", title: "S01E01", captureId, lang: "ja", source: index === 0 ? "drive" : "daemon" })) as LibraryEpisode[];
    const episodes = todayShows([], [], "ja", library)[0].episodes;
    expect(episodes).toEqual([{ id: '["Show",1,1]', label: "S01E01", sourceIds: ["netflix_1", "netflix_2"] }]);
    expect(composeToday([word], [moment, { ...moment, id: "second", episodeId: "netflix:2", focus: "別" }], {
      lang: "ja", now: 100, limit: 20, episodeIds: new Set(["netflix_2"]), library,
    }).map(p => p.id)).toEqual(["episode:second"]);
    const pathItem = { ...moment, episodeId: "Show/S01E01" };
    expect(todayShows([], [pathItem], "ja", library)[0].episodes).toHaveLength(1);
    expect(composeToday([], [pathItem], { lang: "ja", now: 100, limit: 20, library, episodeIds: new Set(["netflix_2"]) })).toMatchObject([{ item: pathItem }]);
    const items = [moment, { ...moment, id: "second", episodeId: "netflix:2", focus: "別" }];
    const result = composeToday([], items, { lang: "ja", now: 100, limit: 20, library, episodeIds: new Set(episodes[0].sourceIds) });
    expect(result.map(p => p.owner === "episode" && p.item)).toEqual(items);
  });
  it("filters both owners to a show and never widens an empty selection", () => {
    const card = { ...word, contexts: [{ source: "episode:elsewhere:line:0", surface: "帰る", atMs: 0 }, word.context!] };
    const options = { lang: "ja", now: 100, limit: 20, episodeIds: new Set(["netflix:1", "netflix:2"]) };
    const items = [moment, { ...moment, id: "second", episodeId: "netflix:2", focus: "別" }, { ...moment, id: "other", episodeId: "other", focus: "外" }];
    const result = composeToday([card, { ...word, lemma: "sample", exploration: true }], items, options);
    expect(result.map(p => p.id)).toEqual(["episode:saved-1", expect.stringContaining("word:"), "episode:second"]);
    expect(result.find(p => p.owner === "word")).toMatchObject({ context: word.context });
    expect(composeToday([word], items, { ...options, episodeIds: new Set() })).toEqual([]);
  });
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
