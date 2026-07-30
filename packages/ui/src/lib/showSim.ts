// Show-selector watchlist logic (SV-30): pure, unit-tested helpers behind
// ShowsPage — client-side sort/filter (a personal watchlist is dozens of
// rows), the dynamic speech-speed threshold, and the watched-show mapping
// that feeds it.

import { showKeyOf } from "./episodeDisplay";
import type { SourceTotal } from "./localDays";
import type { ShowSimulationSummary } from "./types";

// ── Sort + filter ────────────────────────────────────────────────────────

export type SimSortKey = "gainPerHour" | "knownRatio" | "wordsPerMinute" | "rating";

export interface SimSort {
  key: SimSortKey;
  dir: "asc" | "desc";
}

export interface SimFilters {
  /** Any-of; empty = no genre filter. */
  genres: readonly string[];
  minRating: number | null;
  /** [0, 1]. */
  minKnownRatio: number | null;
  maxWpm: number | null;
}

export const NO_FILTERS: SimFilters = {
  genres: [],
  minRating: null,
  minKnownRatio: null,
  maxWpm: null,
};

function sortValue(sim: ShowSimulationSummary, key: SimSortKey): number | null {
  switch (key) {
    case "gainPerHour":
      return sim.gainPerHour;
    case "knownRatio":
      return sim.knownRatio;
    case "wordsPerMinute":
      return sim.wordsPerMinute;
    case "rating":
      return sim.rating;
  }
}

export function sortAndFilter(
  sims: readonly ShowSimulationSummary[],
  sort: SimSort,
  filters: SimFilters,
): ShowSimulationSummary[] {
  const kept = sims.filter(
    (sim) =>
      (filters.genres.length === 0 || sim.genres.some((g) => filters.genres.includes(g))) &&
      (filters.minRating === null || (sim.rating ?? Number.NEGATIVE_INFINITY) >= filters.minRating) &&
      (filters.minKnownRatio === null || sim.knownRatio >= filters.minKnownRatio) &&
      (filters.maxWpm === null || sim.wordsPerMinute <= filters.maxWpm),
  );
  const sign = sort.dir === "asc" ? 1 : -1;
  return kept.sort((a, b) => {
    const va = sortValue(a, sort.key);
    const vb = sortValue(b, sort.key);
    // A missing value (unrated show) sinks whichever way the sort points —
    // "no rating" is an absence, not a very low rating.
    if (va === null && vb === null) return a.title.localeCompare(b.title);
    if (va === null) return 1;
    if (vb === null) return -1;
    return (va - vb) * sign || a.title.localeCompare(b.title);
  });
}

/** Union of the loaded rows' genres — the filter's option list. */
export function allGenres(sims: readonly ShowSimulationSummary[]): string[] {
  const set = new Set<string>();
  for (const sim of sims) for (const genre of sim.genres) set.add(genre);
  return [...set].sort((a, b) => a.localeCompare(b));
}

// ── The dynamic speech-speed threshold ───────────────────────────────────

/** The spec's fallback: red above 120 WPM until real watch history exists. */
export const DEFAULT_WPM_THRESHOLD = 120;

export interface WpmThreshold {
  thresholdWpm: number;
  /** True while no simulated show has been watched — the UI names the basis
   *  ("default 120 WPM" vs "120% of your watched average"). */
  isDefault: boolean;
}

/**
 * The spec's rule, self-activating: 120% of the average simulated speaking
 * speed of the shows the user actually watched (the feature's natural loop —
 * simulate, then watch); the 120 WPM default until that intersection exists.
 */
export function wpmThreshold(
  sims: readonly ShowSimulationSummary[],
  watchedTmdbIds: ReadonlySet<number>,
): WpmThreshold {
  // One entry per SHOW, not per simulation: speaking speed is a property of
  // the show, so the glossed and unglossed variants of a season carry the
  // same number and averaging both would double-weight that show.
  const perShow = new Map<number, number>();
  for (const s of sims) {
    if (watchedTmdbIds.has(s.tmdbId) && s.wordsPerMinute > 0 && !perShow.has(s.tmdbId)) {
      perShow.set(s.tmdbId, s.wordsPerMinute);
    }
  }
  if (perShow.size === 0) {
    return { thresholdWpm: DEFAULT_WPM_THRESHOLD, isDefault: true };
  }
  const speeds = [...perShow.values()];
  const mean = speeds.reduce((sum, wpm) => sum + wpm, 0) / speeds.length;
  return { thresholdWpm: mean * 1.2, isDefault: false };
}

/** The episode fields the watched-show mapping reads — structurally satisfied
 *  by `LibraryEpisode`. */
export interface WatchedEpisodeLike {
  id: string;
  captureId?: string | null;
  showId?: string | null;
  show?: string | null;
}

export interface WatchedShow {
  /** The poster/show key (`usePoster`'s cache key). */
  key: string;
  label: string;
}

/** `netflix:81932329` and its filesystem-safe capture twin
 *  `netflix-81932329` must compare equal. */
function normalizeId(id: string): string {
  return id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Shows watched in the given engagement window: `watch:`/`relisten:` sources
 * matched to library episodes by capture id, grouped to show identity
 * (platform showId where known, else the folder). Best-effort by design —
 * uncaptured watching simply doesn't contribute, and the threshold stays at
 * its default.
 */
export function watchedShows(
  sources: readonly SourceTotal[],
  episodes: readonly WatchedEpisodeLike[],
): WatchedShow[] {
  const watchedIds = new Set<string>();
  for (const s of sources) {
    for (const prefix of ["watch:", "relisten:"]) {
      if (s.source.startsWith(prefix)) watchedIds.add(normalizeId(s.source.slice(prefix.length)));
    }
  }
  if (watchedIds.size === 0) return [];

  const out = new Map<string, WatchedShow>();
  for (const ep of episodes) {
    const capture = ep.captureId ? normalizeId(ep.captureId) : null;
    if (capture === null || !watchedIds.has(capture)) continue;
    const folder = showKeyOf(ep);
    const key = ep.showId?.trim() || folder;
    if (!key || out.has(key)) continue;
    out.set(key, { key, label: ep.show?.trim() || folder || key });
  }
  return [...out.values()];
}

// ── Small display/progress helpers ───────────────────────────────────────

/** Rolling-mean ETA for the staged per-episode fetches: milliseconds until
 *  done, or null before the first completed sample. */
export function etaMs(sampleMs: readonly number[], remaining: number): number | null {
  if (sampleMs.length === 0) return null;
  const mean = sampleMs.reduce((a, b) => a + b, 0) / sampleMs.length;
  return Math.round(mean * remaining);
}

/** `510` → `"8h 30m"`. */
export function formatRuntime(totalMinutes: number): string {
  const minutes = Math.round(totalMinutes);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
