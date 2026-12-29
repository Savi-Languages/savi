import type { ShowSeasonEpisode } from "../../lib/types";

export type Phase = "search" | "setup" | "running";

/** TMDB often omits episode (or film) runtimes; this stands in until the
 *  user edits it. */
export const FALLBACK_RUNTIME_MIN = 40;

/** The setup step's data, unified across a TV season and a film — a movie is
 *  modeled as a single synthetic episode (`episodeNumber: 1`) so the rest of
 *  the pipeline (runtime defaults, the staged fetch, the simulate call)
 *  doesn't need to know which kind it's driving. */
export interface MediaSetup {
  title: string;
  posterUrl: string | null;
  rating: number | null;
  genres: string[];
  /** TV only — how many seasons the show has, for the season selector. */
  seasonCount: number;
  episodes: ShowSeasonEpisode[];
}

/** Subtitle file types the picker offers, in both upload controls. */
/** The one-line summary shown beside a fetched episode. Named because the
 *  inline form ran to 84 columns and prettier will not break JSX text. */
export const doneSummary = (p: { lemmaCounts: unknown[]; cueCount: number }) =>
  `${p.lemmaCounts.length} word${p.lemmaCounts.length === 1 ? "" : "s"} · ` +
  `${p.cueCount} cue${p.cueCount === 1 ? "" : "s"}`;
