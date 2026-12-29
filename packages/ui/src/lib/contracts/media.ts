// ── Show selector (SV-30) ────────────────────────────────────────────────

/** One hit of `GET /v2/shows/search`. */
export interface ShowSearchResult {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
}

export interface ShowSearchResponse {
  results: ShowSearchResult[];
}

/** `GET /v2/shows/{tmdbId}/season/{n}`. */
export interface ShowSeasonResponse {
  show: {
    tmdbId: number;
    title: string;
    year: number | null;
    posterUrl: string | null;
    /** TMDB vote_average; null = unrated. */
    rating: number | null;
    genres: string[];
    seasonCount: number;
  };
  season: {
    seasonNumber: number;
    episodes: ShowSeasonEpisode[];
  };
}

export interface ShowSeasonEpisode {
  episodeNumber: number;
  name: string | null;
  /** TMDB frequently omits runtimes — the setup screen substitutes an
   *  editable default. */
  runtimeMinutes: number | null;
}

/** `GET /v2/media/movie/{tmdbId}` (SV-48) — a film's full detail, the movie
 *  counterpart to `ShowSeasonResponse`. TMDB's movie search carries neither
 *  runtime nor genre names, so this round trip always precedes a simulation.
 *  `runtimeMinutes` is just as often missing as an episode's — the setup
 *  screen substitutes the same editable default. */
export interface MediaMovieDetail {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  rating: number | null;
  genres: string[];
  runtimeMinutes: number | null;
}

export interface LemmaCountPayload {
  lemma: string;
  count: number;
  /** Mid-cue occurrences and how many were capitalized — the server's
   *  evidence for spotting character names (cue-initial capitalization is
   *  just orthography). Pass through untouched. */
  midCueCount?: number;
  midCueUpper?: number;
}

/** One processed episode from `POST /v2/shows/episode-subtitles` or
 *  `/parse-subtitles` — held client-side between the staged fetches and the
 *  final simulate call. */
export interface EpisodeSubtitlesPayload {
  episodeNumber: number;
  lemmaCounts: LemmaCountPayload[];
  /** RAW whitespace tokens (WPM numerator) — deliberately a different count
   *  from the reportable lemmaCounts. */
  tokenCount: number;
  /** Overlap-merged cue time, silences excluded (WPM denominator). */
  speakingMs: number;
  cueCount: number;
  subtitleFileName: string | null;
  /** Where the file came from — the user's cached upload outranks the
   *  provider on fetch. */
  source?: "upload" | "opensubtitles";
}

export interface SimulateEpisodeIn {
  episodeNumber: number;
  /** The FINAL runtime — TMDB's value or the user's edit of a missing one. */
  runtimeMinutes: number;
  tokenCount: number;
  speakingMs: number;
  lemmaCounts: LemmaCountPayload[];
}

/** SV-48: the media-neutral simulate request — was `SimulateShowRequest`.
 *  `seasonNumber` is required for `"tv"` and MUST be omitted entirely for
 *  `"movie"` — the server 400s a movie request that includes one (it would
 *  fork the film's identity and duplicate the watchlist row on re-run). */
export interface SimulateMediaRequest {
  lang: string;
  tmdbId: number;
  mediaType: "tv" | "movie";
  seasonNumber?: number;
  title: string;
  posterUrl?: string | null;
  rating?: number | null;
  genres: string[];
  reviewsPerDay: number;
  viewMinutesPerDay: number;
  /** Watch with inline glossing on (default posture). Changes the learning
   *  dynamics AND how knownRatio reads — the watchlist labels it per row. */
  watchGlossed: boolean;
  episodes: SimulateEpisodeIn[];
}

/** One watchlist row (`GET /v2/shows/simulations`, also served at
 *  `GET /v2/media/simulations` — same handler, same shape). */
export interface ShowSimulationSummary {
  id: string;
  lang: string;
  tmdbId: number;
  /** SV-48: "tv" or "movie". */
  mediaType: "tv" | "movie";
  /** `null` for a film, which has no season. */
  seasonNumber: number | null;
  title: string;
  posterUrl: string | null;
  rating: number | null;
  genres: string[];
  episodeCount: number;
  totalRuntimeMinutes: number;
  /** [0, 1] token-weighted expected un-glossed recall (red < 0.7). */
  knownRatio: number;
  /** Show-attributable gained lemmas per RUNTIME hour — the headline.
   *  Counted after a 60-day reviews-only settle period, net of the
   *  counterfactual. */
  gainPerHour: number;
  gainedCount: number;
  /** New words the show introduces into the review pipeline (no prior
   *  card); `gainedCount` is the subset predicted to mature. */
  seededCount: number;
  /** Raw tokens per minute of merged speaking time. */
  wordsPerMinute: number;
  speakingMs: number;
  tokenCount: number;
  reviewsPerDay: number;
  viewMinutesPerDay: number;
  watchGlossed: boolean;
  simDays: number;
  createdAtMs: number;
}

export interface SimulationsResponse {
  simulations: ShowSimulationSummary[];
}

export interface GainBand {
  /** 1-based 1000-lemma band. */
  band: number;
  /** "1–1000" style. */
  label: string;
  count: number;
}

export interface GainSupersense {
  /** WordNet lexicographer file, e.g. "noun.food". */
  domain: string;
  label: string;
  count: number;
}

/** Full detail (`GET /v2/shows/simulations/{id}` / the simulate response). */
export interface ShowSimulationDetail extends ShowSimulationSummary {
  /** False for languages without frequency data — hide the distribution
   *  panel, while core metrics still stand. */
  distributionAvailable: boolean;
  gainBands: GainBand[];
  gainOffList: number;
  gainSupersenses: GainSupersense[];
}
