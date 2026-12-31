import { expect, it } from "vitest";
import {
  legacyShelfPage,
  reviewEpisodeIdentity,
  type ShelfQuery,
} from "./reviewEpisodeShelf";
import type { WatchReviewItem } from "./watchReview";

const query: ShelfQuery = { lang: "ja", all: false, limit: 1 };
function capture(
  id: string,
  title: string,
  extra: Partial<WatchReviewItem> = {},
): WatchReviewItem {
  return {
    id,
    episodeId: id,
    episodeTitle: title,
    show: "Antihero",
    lang: "ja",
    lineStartMs: 1000,
    lineEndMs: 2000,
    lineText: "台詞",
    focus: "",
    meaning: "",
    reason: "",
    kind: "bookmark",
    state: "bookmark",
    createdAtMs: 1,
    dueAtMs: 1,
    dismissed: false,
    ...extra,
  };
}

it("hides incomplete subtitle actions while retaining real practice", () => {
  const pending = capture("pending", "Interrupted", {
    bookmarked: false,
    focus: "猫",
    reason: "Saved while watching",
  });
  const scheduled = capture("scheduled", "Learning", {
    bookmarked: false,
    state: "scheduled",
  });
  const bookmark = capture("save", "Saved", { bookmarked: true });
  const candidate = capture("candidate", "Candidate", {
    state: "candidate",
    kind: "hover",
    bookmarked: false,
  });
  const legacy = capture("legacy", "Legacy");
  const rows = [pending, scheduled, bookmark, candidate, legacy];
  for (const all of [false, true]) {
    const page = legacyShelfPage(rows, { ...query, limit: 24, all }, 10);
    expect(page.episodes.map((group) => group.title).sort()).toEqual([
      "Candidate",
      "Learning",
      "Legacy",
      "Saved",
    ]);
  }
  const episode = reviewEpisodeIdentity(pending).key;
  const scope = { ...query, episode, show: pending.show };
  expect(legacyShelfPage(rows, scope, 10).items).toEqual([]);
  const retried = [{ ...pending, bookmarked: true }];
  expect(legacyShelfPage(retried, scope, 10).items).toEqual(retried);
});

it(
  "joins only matching numbered episodes " +
    "and keeps the original recording IDs",
  () => {
    const items = [
      capture("reading:doc:8", "Antihero S1E02"),
      capture("watch:2", "S01E2 Episode 2"),
      capture("other", "S01E02 Episode 3"),
      capture("other-show", "Antihero S01E02", { show: "Violet Evergarden" }),
      capture("book-one", "S01E02", { show: "Reading" }),
      capture("book-two", "S01E02", { show: "Reading" }),
    ];
    const page = legacyShelfPage(items, { ...query, limit: 12 }, 10);
    expect(page.episodes).toHaveLength(5);
    const merged = page.episodes.find((e) => e.saved === 2)!;
    expect(merged.title).toBe("Antihero S01E02");
    const batch = {
      ...query,
      show: merged.show,
      episode: merged.key,
      limit: 24,
    };
    expect(legacyShelfPage(items, batch, 10).items.map((i) => i.id)).toEqual([
      "reading:doc:8",
      "watch:2",
    ]);
    expect(
      legacyShelfPage(items, { ...batch, ids: ["watch:2"] }, 10).items,
    ).toEqual([items[1]]);
    expect(
      reviewEpisodeIdentity(capture("reading:a:4", "Free reading")).key,
    ).toBe(reviewEpisodeIdentity(capture("reading:a:23", "Free reading")).key);
  },
);

it("keeps full-width searches and numeric ordering stable across pages", () => {
  const items = ["10", "1", "2"].map((n) => capture(n, "Episode " + n));
  items.push(
    capture("later", "Episode 3", { state: "scheduled", dueAtMs: 20 }),
  );
  const q = { ...query, q: "ＥＰＩＳＯＤＥ" };
  const titles: string[] = [];
  let page = legacyShelfPage(items, q, 10);
  for (;;) {
    titles.push(...page.episodes.map((e) => e.title));
    if (!page.next) break;
    page = legacyShelfPage(items, { ...q, after: page.next }, 10);
  }
  expect(titles).toEqual(["Episode 1", "Episode 2", "Episode 10"]);
  const all = legacyShelfPage(items, { ...q, all: true, limit: 24 }, 10);
  expect(all.episodes[2]).toMatchObject({
    title: "Episode 3",
    ready: 0,
    nextDue: 20,
  });
});

it("reuses a snapshot while cards come due and updates after a grade", () => {
  const items = [
    capture("one", "Episode 1", { state: "scheduled", dueAtMs: 20 }),
  ];
  expect(legacyShelfPage(items, query, 10).episodes).toEqual([]);
  expect(legacyShelfPage(items, query, 20).episodes[0].ready).toBe(1);
  const graded = [{ ...items[0], dueAtMs: 1000 }];
  expect(legacyShelfPage(graded, query, 21).episodes).toEqual([]);
});

it("counts due items across every episode of a paged show", () => {
  const cards = [
    capture("a", "S01E01", { state: "scheduled", kind: "learn" }),
    capture("b", "S01E02", { state: "scheduled", kind: "learn" }),
    capture("c", "S01E03", { state: "scheduled", kind: "learn", dueAtMs: 99 }),
    capture("d", "S01E02", { show: "Zoo", state: "scheduled", kind: "learn" }),
    capture("e", "S01E04", { lang: "es", state: "scheduled", kind: "learn" }),
  ];
  const page = legacyShelfPage(cards, { ...query, shows: true }, 10);
  expect(page.shows).toEqual(["Antihero"]);
  expect(page.showCounts).toEqual([{ name: "Antihero", episodes: 3, due: 2 }]);
  expect(page.next).toBeTruthy();
  const next = legacyShelfPage(
    cards,
    { ...query, shows: true, after: page.next! },
    10,
  );
  expect(next.showCounts).toEqual([{ name: "Zoo", episodes: 1, due: 1 }]);
});
