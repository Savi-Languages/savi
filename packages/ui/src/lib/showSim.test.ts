import { describe, expect, it } from "vitest";
import type { SourceTotal } from "./localDays";
import {
  allGenres,
  DEFAULT_WPM_THRESHOLD,
  etaMs,
  formatRuntime,
  headlinePerHour,
  NO_FILTERS,
  sortAndFilter,
  watchedShows,
  wpmThreshold,
} from "./showSim";
import type { ShowSimulationSummary } from "./types";

function sim(over: Partial<ShowSimulationSummary>): ShowSimulationSummary {
  return {
    id: "s1",
    lang: "es",
    tmdbId: 1,
    seasonNumber: 1,
    title: "Dark",
    posterUrl: null,
    rating: 8.0,
    genres: ["Drama"],
    episodeCount: 10,
    totalRuntimeMinutes: 500,
    knownRatio: 0.8,
    gainPerHour: 5,
    gainedCount: 40,
    seededCount: 120,
    wordsPerMinute: 120,
    speakingMs: 1_000_000,
    tokenCount: 10_000,
    reviewsPerDay: 20,
    viewMinutesPerDay: 60,
    watchGlossed: true,
    simDays: 9,
    createdAtMs: 1,
    ...over,
  };
}

describe("sortAndFilter", () => {
  const sims = [
    sim({ id: "a", title: "A", gainPerHour: 2, knownRatio: 0.9, wordsPerMinute: 100, rating: 6, genres: ["Drama"] }),
    sim({ id: "b", title: "B", gainPerHour: 8, knownRatio: 0.6, wordsPerMinute: 150, rating: 9, genres: ["Comedy"] }),
    sim({ id: "c", title: "C", gainPerHour: 5, knownRatio: 0.75, wordsPerMinute: 120, rating: null, genres: ["Drama", "Crime"] }),
  ];

  it("sorts by gain per hour descending by default shape", () => {
    const out = sortAndFilter(sims, { key: "gainPerHour", dir: "desc" }, NO_FILTERS);
    expect(out.map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("sorts ascending when asked", () => {
    const out = sortAndFilter(sims, { key: "knownRatio", dir: "asc" }, NO_FILTERS);
    expect(out.map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("sinks unrated rows regardless of direction", () => {
    for (const dir of ["asc", "desc"] as const) {
      const out = sortAndFilter(sims, { key: "rating", dir }, NO_FILTERS);
      expect(out[out.length - 1].id).toBe("c");
    }
  });

  it("filters by genre as any-of", () => {
    const out = sortAndFilter(
      sims,
      { key: "gainPerHour", dir: "desc" },
      { ...NO_FILTERS, genres: ["Crime", "Comedy"] },
    );
    expect(out.map((s) => s.id)).toEqual(["b", "c"]);
  });

  it("applies the numeric thresholds", () => {
    const out = sortAndFilter(
      sims,
      { key: "gainPerHour", dir: "desc" },
      { genres: [], minRating: 5, minKnownRatio: 0.7, maxWpm: 120 },
    );
    // b fails knownRatio+wpm, c fails rating (null < 5), a passes.
    expect(out.map((s) => s.id)).toEqual(["a"]);
  });
});

describe("headlinePerHour", () => {
  it("sums new + reinforced when the recall-delta pair is present", () => {
    const h = headlinePerHour(sim({ gainPerHour: 5, newPerHour: 9.5, reinforcedPerHour: 3.25 }));
    expect(h.value).toBeCloseTo(12.75);
    expect(h.legacy).toBe(false);
    expect(h.split).toEqual({ newPerHour: 9.5, reinforcedPerHour: 3.25 });
  });

  it("falls back to the matured-count figure on legacy rows", () => {
    for (const over of [
      { newPerHour: null, reinforcedPerHour: null },
      { newPerHour: undefined, reinforcedPerHour: undefined },
    ]) {
      const h = headlinePerHour(sim({ gainPerHour: 5, ...over }));
      expect(h.value).toBe(5);
      expect(h.legacy).toBe(true);
      expect(h.split).toBeNull();
    }
  });

  it("drives the gainPerHour sort, so legacy and new rows compare on one axis", () => {
    const rows = [
      sim({ id: "legacy", title: "L", gainPerHour: 10 }),
      sim({ id: "rewatch", title: "R", gainPerHour: 1, newPerHour: 2, reinforcedPerHour: 14 }),
      sim({ id: "small", title: "S", gainPerHour: 3, newPerHour: 1, reinforcedPerHour: 1 }),
    ];
    const out = sortAndFilter(rows, { key: "gainPerHour", dir: "desc" }, NO_FILTERS);
    expect(out.map((s) => s.id)).toEqual(["rewatch", "legacy", "small"]);
  });
});

describe("allGenres", () => {
  it("unions and sorts the loaded rows' genres", () => {
    const sims = [sim({ genres: ["Drama", "Crime"] }), sim({ id: "x", genres: ["Comedy", "Drama"] })];
    expect(allGenres(sims)).toEqual(["Comedy", "Crime", "Drama"]);
  });
});

describe("wpmThreshold", () => {
  it("defaults to 120 WPM until a simulated show has been watched", () => {
    expect(wpmThreshold([sim({})], new Set())).toEqual({
      thresholdWpm: DEFAULT_WPM_THRESHOLD,
      isDefault: true,
      basis: "default",
    });
  });

  it("is 120% of the watched shows' average simulated speed", () => {
    const sims = [
      sim({ id: "a", tmdbId: 1, wordsPerMinute: 100 }),
      sim({ id: "b", tmdbId: 2, wordsPerMinute: 140 }),
      sim({ id: "c", tmdbId: 3, wordsPerMinute: 999 }), // not watched — ignored
    ];
    const out = wpmThreshold(sims, new Set([1, 2]));
    expect(out.isDefault).toBe(false);
    expect(out.thresholdWpm).toBeCloseTo(1.2 * 120);
  });

  it("ignores watched rows with no measured speed", () => {
    const sims = [sim({ id: "a", tmdbId: 1, wordsPerMinute: 0 })];
    expect(wpmThreshold(sims, new Set([1])).isDefault).toBe(true);
  });

  it("counts a show once even when both glossing variants are simulated", () => {
    // Speaking speed is a property of the SHOW, identical in both variants, so
    // averaging both rows would double-weight that show against the others.
    const sims = [
      sim({ id: "a1", tmdbId: 1, wordsPerMinute: 100, watchGlossed: true }),
      sim({ id: "a2", tmdbId: 1, wordsPerMinute: 100, watchGlossed: false }),
      sim({ id: "b", tmdbId: 2, wordsPerMinute: 140, watchGlossed: true }),
    ];
    expect(wpmThreshold(sims, new Set([1, 2])).thresholdWpm).toBeCloseTo(1.2 * 120);
  });
});

describe("wpmThreshold (measured speech)", () => {
  const ZERO = { speakingMs: 0, spokenTokenCount: 0 };
  const speech = (over: Partial<Record<"watch" | "relisten" | "listen" | "ambient" | "flashcard", { speakingMs: number; spokenTokenCount: number }>>) => ({
    flashcard: ZERO,
    watch: ZERO,
    relisten: ZERO,
    listen: ZERO,
    ambient: ZERO,
    ...over,
  });

  it("prefers measured watch+relisten WPM over the simulated proxy", () => {
    // 20 min of watched speech at 150 WPM + 10 min relistened at 120 WPM →
    // 4200 tokens / 30 min = 140 measured; threshold 1.2 × 140. The simulated
    // numbers (which would say 100) must not participate at all.
    const out = wpmThreshold(
      [sim({ tmdbId: 1, wordsPerMinute: 100 })],
      new Set([1]),
      speech({
        watch: { speakingMs: 20 * 60_000, spokenTokenCount: 3_000 },
        relisten: { speakingMs: 10 * 60_000, spokenTokenCount: 1_200 },
      }),
    );
    expect(out.basis).toBe("measured");
    expect(out.isDefault).toBe(false);
    expect(out.thresholdWpm).toBeCloseTo(1.2 * 140);
  });

  it("never counts ambient, listen, or flashcard speech in the average", () => {
    // An hour of fast ambient audio must not move the threshold: with no
    // watch/relisten speech it falls back to the simulated proxy.
    const out = wpmThreshold(
      [sim({ tmdbId: 1, wordsPerMinute: 100 })],
      new Set([1]),
      speech({
        ambient: { speakingMs: 60 * 60_000, spokenTokenCount: 12_000 },
        listen: { speakingMs: 60 * 60_000, spokenTokenCount: 12_000 },
        flashcard: { speakingMs: 60 * 60_000, spokenTokenCount: 12_000 },
      }),
    );
    expect(out.basis).toBe("simulated");
    expect(out.thresholdWpm).toBeCloseTo(1.2 * 100);
  });

  it("needs ten minutes of measured speech before trusting it", () => {
    // One short clip is not a speaking-speed profile; below the floor the
    // simulated proxy still rules.
    const out = wpmThreshold(
      [sim({ tmdbId: 1, wordsPerMinute: 100 })],
      new Set([1]),
      speech({ watch: { speakingMs: 5 * 60_000, spokenTokenCount: 900 } }),
    );
    expect(out.basis).toBe("simulated");

    const enough = wpmThreshold(
      [sim({ tmdbId: 1, wordsPerMinute: 100 })],
      new Set([1]),
      speech({ watch: { speakingMs: 10 * 60_000, spokenTokenCount: 1_800 } }),
    );
    expect(enough.basis).toBe("measured");
  });

  it("degrades to the default when nothing measured and nothing watched", () => {
    const out = wpmThreshold([sim({ tmdbId: 1 })], new Set(), speech({}));
    expect(out).toEqual({ thresholdWpm: DEFAULT_WPM_THRESHOLD, isDefault: true, basis: "default" });
  });
});

describe("watchedShows", () => {
  const source = (s: string): SourceTotal => ({ source: s, kind: "watch", engagedMs: 60_000 });
  const episodes = [
    {
      id: "Dark/S01E03 Secrets",
      captureId: "netflix-81932329",
      showId: "netflix:80209013",
      show: "Dark",
    },
    {
      id: "Dark/S01E04 Doubles",
      captureId: "netflix-99999999",
      showId: "netflix:80209013",
      show: "Dark",
    },
    { id: "Otra Cosa/E1", captureId: "youtube-abc123", showId: null, show: "Otra Cosa" },
  ];

  it("maps watch sources through capture ids to show identities", () => {
    // The engagement source carries the RAW platform id (colon form); the
    // library's capture id is its filesystem-safe twin — normalization joins.
    const out = watchedShows([source("watch:netflix:81932329")], episodes);
    expect(out).toEqual([{ key: "netflix:80209013", label: "Dark" }]);
  });

  it("accepts relisten sources and dedupes a show watched via many episodes", () => {
    const out = watchedShows(
      [source("watch:netflix:81932329"), source("relisten:netflix-99999999")],
      episodes,
    );
    expect(out).toEqual([{ key: "netflix:80209013", label: "Dark" }]);
  });

  it("falls back to the folder key for shows without a platform id", () => {
    const out = watchedShows([source("watch:youtube:abc123")], episodes);
    expect(out).toEqual([{ key: "Otra Cosa", label: "Otra Cosa" }]);
  });

  it("ignores ambient and flashcard sources and unmatched ids", () => {
    const out = watchedShows(
      [source("ambient:com.spotify.client"), source("flashcard:xyz"), source("watch:netflix:0")],
      episodes,
    );
    expect(out).toEqual([]);
  });
});

describe("etaMs", () => {
  it("is null before the first sample", () => {
    expect(etaMs([], 5)).toBeNull();
  });

  it("is the rolling mean times the remaining count", () => {
    expect(etaMs([1000, 3000], 4)).toBe(8000);
    expect(etaMs([2000], 0)).toBe(0);
  });
});

describe("formatRuntime", () => {
  it("reads as hours and minutes", () => {
    expect(formatRuntime(45)).toBe("45m");
    expect(formatRuntime(510)).toBe("8h 30m");
    expect(formatRuntime(480)).toBe("8h");
    expect(formatRuntime(0)).toBe("0m");
  });
});
