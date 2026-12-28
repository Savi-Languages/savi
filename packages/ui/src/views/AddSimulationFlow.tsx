import "../coast/viewing.css";
import { guardAccount } from "../lib/accountSubject";
import ChoiceGroup from "../coast/ChoiceGroup";
import { Glyph } from "../coast/studio/Glyph";
import LoadingLabel from "./LoadingLabel";
import "./simulationSetup.css";
// The add-simulation flow (SV-30), rendered inline atop the watchlist (no
// modals): search a show → pick the season → set the rates → run. The run is
// the client-driven staging pipeline — one episode-subtitles request per
// episode (REAL progress + rolling ETA, driven through lib/addSimFlow's pure
// reducer), the per-episode 404 → upload fallback, the flow-level 412 (no
// key → Settings) and 429 (quota) halts — then one blocking simulate call
// under the fake progress bar (its sanctioned use: no progress channel).

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { matchesLanguage } from "../lib/languageTag";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { useAppLang } from "../lib/appLang";
import {
  cachedUploadEpisodes,
  doneCount,
  initialRun,
  nextPending,
  payloads,
  runReducer,
  type RunEvent,
  type RunState,
} from "../lib/addSimFlow";
import { trackAnalyticsEvent } from "../lib/analytics";
import { ApiError } from "../lib/api";
import { toSaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import { navigate } from "../lib/navigation";
import { etaMs } from "../lib/showSim";
import type {
  ShowSearchResult,
  ShowSeasonEpisode,
  ShowSimulationDetail,
  ShowSimulationSummary,
} from "../lib/types";
import Icon from "./Icon";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
import ReadingDialog from "./ReadingDialog";
import { faultHeadline } from "./faultPresentation";

interface Props {
  suggestions?: readonly ShowSimulationSummary[];
  /** "tv" renders the season picker and simulates one season; "movie" skips
   *  straight to setup with a single synthetic episode and never sends
   *  `seasonNumber` — the server 400s a movie request that includes one. */
  mediaType: "tv" | "movie";
  /** Re-run: jump straight to the season/rates of an existing row. */
  prefill: ShowSimulationSummary | null;
  onClose(): void;
  /** A finished simulation — persisted server-side; the caller refreshes. */
  onDone(detail: ShowSimulationDetail): void;
}

type Phase = "search" | "setup" | "running";

/** TMDB often omits episode (or film) runtimes; this stands in until the
 *  user edits it. */
const FALLBACK_RUNTIME_MIN = 40;

/** The setup step's data, unified across a TV season and a film — a movie is
 *  modeled as a single synthetic episode (`episodeNumber: 1`) so the rest of
 *  the pipeline (runtime defaults, the staged fetch, the simulate call)
 *  doesn't need to know which kind it's driving. */
interface MediaSetup {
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
const doneSummary = (p: { lemmaCounts: unknown[]; cueCount: number }) =>
  `${p.lemmaCounts.length} word${p.lemmaCounts.length === 1 ? "" : "s"} · ` +
  `${p.cueCount} cue${p.cueCount === 1 ? "" : "s"}`;

const ACCEPT_SUBTITLES =
  ".srt,.vtt,.xml,.ttml,.dfxp,text/plain,text/xml,application/xml";

export default function AddSimulationFlow({
  mediaType: initialType,
  suggestions = [],
  prefill,
  onClose,
  onDone,
}: Props) {
  const lang = useAppLang();
  const [mediaType, selectType] = useState(initialType);
  const [phase, setPhase] = useState<Phase>(
    prefill !== null ? "setup" : "search",
  );

  // ── search ──
  const [query, setQuery] = useState("");
  const searchRequest = useRef(0);
  const [results, setResults] = useState<ShowSearchResult[] | null>(null);
  const [searchState, setSearchState] = useState<
    "idle" | "busy" | "unavailable" | "error"
  >("idle");
  const [searchError, setSearchError] = useState<SaviError | null>(null);

  // ── setup (season + rates) ──
  const [picked, setPicked] = useState<{
    tmdbId: number;
    title: string;
  } | null>(
    prefill !== null ? { tmdbId: prefill.tmdbId, title: prefill.title } : null,
  );
  const [seasonNumber, setSeasonNumber] = useState(prefill?.seasonNumber ?? 1);
  const [setup, setSetup] = useState<MediaSetup | null>(null);
  const [setupError, setSetupError] = useState<SaviError | null>(null);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [defaultRuntime, setDefaultRuntime] = useState(
    String(FALLBACK_RUNTIME_MIN),
  );
  const [reviewsPerDay, setReviewsPerDay] = useState(
    String(prefill?.reviewsPerDay ?? 20),
  );
  const [reviewsEstimated, setReviewsEstimated] = useState(true);
  const [viewMinutesPerDay, setViewMinutesPerDay] = useState(
    String(prefill?.viewMinutesPerDay ?? 60),
  );
  const editedRates = useRef({ reviews: false, minutes: false });
  const [watchGlossed, setWatchGlossed] = useState(
    prefill?.watchGlossed ?? true,
  );
  const [hasKeys, setHasKeys] = useState<boolean | null>(null);

  // ── running ──
  const [run, setRun] = useState<RunState | null>(null);
  const runRef = useRef<RunState | null>(null);
  const drivingRef = useRef(false);
  const aliveRef = useRef(true);
  const [simulating, setSimulating] = useState(false);
  const simulatingRef = useRef(false);
  const [attempt, retry] = useState(0);
  const [simError, setSimError] = useState<SaviError | null>(null);
  // Set once the user has looked at the your-file episodes and said go. A
  // cached upload resolves instantly and silently, so without this pause a
  // wrong file would feed the simulation before anyone could see it named.
  const [uploadsConfirmed, setUploadsConfirmed] = useState(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Setup detail — a TV season (refetched when the show or season changes)
  // or a film's detail (fetched once per pick; it has no season to vary).
  useEffect(() => {
    if (picked === null) return;
    let alive = true;
    setSetup(null);
    setSetupError(null);
    const request =
      mediaType === "movie"
        ? api.movieDetail(picked.tmdbId).then((detail): MediaSetup => ({
            title: detail.title,
            posterUrl: detail.posterUrl,
            rating: detail.rating,
            genres: detail.genres,
            seasonCount: 1,
            episodes: [
              {
                episodeNumber: 1,
                name: null,
                runtimeMinutes: detail.runtimeMinutes,
              },
            ],
          }))
        : api
            .mediaSeason(picked.tmdbId, seasonNumber)
            .then((res): MediaSetup => ({
              title: res.show.title,
              posterUrl: res.show.posterUrl,
              rating: res.show.rating,
              genres: res.show.genres,
              seasonCount: res.show.seasonCount,
              episodes: res.season.episodes,
            }));
    request
      .then((next) => alive && setSetup(next))
      .catch(
        (e) =>
          alive &&
          setSetupError(
            toSaviError(e, {
              component: "ui.addSimulationFlow",
              code: "load_failed",
            }),
          ),
      );
    return () => {
      alive = false;
    };
  }, [picked, seasonNumber, mediaType, setupAttempt]);

  // Rate prefills, once per open. The overview's throughput is the user's own
  // measured pace — unless it is the cold-start default, which must be
  // labeled an estimate rather than presented as measurement.
  useEffect(() => {
    if (prefill !== null) {
      setReviewsEstimated(false);
      return;
    }
    let alive = true;
    api
      .getReviewOverview(lang)
      .then((overview) => {
        if (!alive || editedRates.current.reviews) return;
        const rate = Math.round(overview.throughputPerDay);
        if (!Number.isFinite(rate)) return;
        setReviewsPerDay(String(Math.max(1, Math.min(500, rate))));
        setReviewsEstimated(overview.throughputIsDefault ?? true);
      })
      .catch(() => {});
    const now = Date.now();
    api
      .engagementStats({ lang, fromMs: now - 30 * 86_400_000, toMs: now })
      .then((report) => {
        if (!alive || editedRates.current.minutes) return;
        const watchMs = report.totals.watchMs + report.totals.relistenMs;
        const perDay = Math.round(watchMs / 30 / 60_000);
        if (perDay >= 15) setViewMinutesPerDay(String(perDay));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [lang, prefill]);

  // Key presence — shown in setup so the 412 surprise happens before the run.
  const checkKeys = () => {
    api
      .listApiKeys("opensubtitles")
      .then((res) => setHasKeys(res.keys.length > 0))
      .catch(() => setHasKeys(null));
  };
  useEffect(checkKeys, []);

  const apply = (ev: RunEvent) => {
    if (runRef.current === null) return;
    runRef.current = runReducer(runRef.current, ev);
    setRun(runRef.current);
  };

  /** The sequential fetcher. Re-entered after any user action that frees an
   *  episode (retry/resume); a single in-flight request at a time keeps the
   *  ETA honest and stays polite to OpenSubtitles' rate limits. */
  const drive = async () => {
    if (drivingRef.current || picked === null) return;
    drivingRef.current = true;
    try {
      for (;;) {
        if (!aliveRef.current || runRef.current === null) return;
        const episode = nextPending(runRef.current);
        if (episode === null) return;
        apply({ type: "fetching", episode });
        const started = Date.now();
        try {
          const payload = await api.fetchMediaSubtitles({
            lang,
            mediaType,
            tmdbId: picked.tmdbId,
            ...(mediaType === "tv"
              ? { seasonNumber, episodeNumber: episode }
              : {}),
          });
          if (!aliveRef.current) return;
          apply({
            type: "fetched",
            episode,
            payload,
            elapsedMs: Date.now() - started,
          });
        } catch (e) {
          if (!aliveRef.current) return;
          const status = e instanceof ApiError ? e.status : 0;
          if (status === 404) apply({ type: "notFound", episode });
          else if (status === 412) apply({ type: "noKey" });
          else if (status === 429)
            apply({
              type: "quota",
              fault: toSaviError(e, {
                component: "ui.addSimulationFlow",
                code: "quota_exhausted",
              }),
            });
          else
            apply({
              type: "failed",
              episode,
              fault: toSaviError(e, {
                component: "ui.addSimulationFlow",
                code: "save_failed",
              }),
            });
        }
      }
    } finally {
      drivingRef.current = false;
    }
  };

  const startRun = () => {
    if (setup === null) return;
    const numbers = setup.episodes.map((e) => e.episodeNumber);
    runRef.current = initialRun(numbers);
    setRun(runRef.current);
    setSimError(null);
    trackAnalyticsEvent({
      event: "show_simulation_started",
      properties: { episode_count: numbers.length },
    });
    setPhase("running");
    void drive();
  };

  // All payloads in → the one blocking compute call, unless some episodes
  // came from the user's own files: those pause for a look first (see
  // `uploadsConfirmed`).
  useEffect(() => {
    if (
      run === null ||
      simulatingRef.current ||
      setup === null ||
      picked === null
    )
      return;
    const eps = payloads(run);
    if (eps === null) return;
    if (cachedUploadEpisodes(run).length > 0 && !uploadsConfirmed) return;
    setSimError(null);
    simulatingRef.current = true;
    setSimulating(true);
    const runtimeOf = (episodeNumber: number): number =>
      setup.episodes.find((e) => e.episodeNumber === episodeNumber)
        ?.runtimeMinutes ?? Number(defaultRuntime);
    api
      .simulateMedia({
        lang,
        tmdbId: picked.tmdbId,
        mediaType,
        ...(mediaType === "tv" ? { seasonNumber } : {}),
        title: setup.title,
        posterUrl: setup.posterUrl,
        rating: setup.rating,
        genres: setup.genres,
        reviewsPerDay: Number(reviewsPerDay),
        viewMinutesPerDay: Number(viewMinutesPerDay),
        watchGlossed,
        episodes: eps.map((p) => ({
          episodeNumber: p.episodeNumber,
          runtimeMinutes: runtimeOf(p.episodeNumber),
          tokenCount: p.tokenCount,
          speakingMs: p.speakingMs,
          lemmaCounts: p.lemmaCounts,
        })),
      })
      .then((detail) => {
        if (!aliveRef.current) return;
        trackAnalyticsEvent({
          event: "show_simulation_completed",
          properties: { episode_count: eps.length },
        });
        onDone(detail);
      })
      .catch((e) => {
        if (!aliveRef.current) return;
        simulatingRef.current = false;
        setSimulating(false);
        setSimError(
          toSaviError(e, {
            component: "ui.addSimulationFlow",
            code: "save_failed",
          }),
        );
      });
    // Payload completion is the trigger. (The directive sits directly above
    // the line it governs; the 80-column wrap had split it from its reason.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, uploadsConfirmed, attempt]);

  const titles = {
    search: "Find a title",
    setup: "Viewing plan",
    running: simulating ? "Estimating progress" : "Prepare subtitles",
  };
  return (
    <div
      data-testid="add-simulation-flow"
      data-phase={phase}
      className="contents"
    >
      <ReadingDialog
        page={phase !== "search"}
        title={titles[phase]}
        onClose={onClose}
        dismissOnBackdrop={phase !== "running"}
      >
        {(phase === "setup" || simulating) && (
          <div data-coast-art="" className="plan-cover">
            {setup?.posterUrl ? (
              <img alt="" src={setup.posterUrl} />
            ) : (
              <Glyph name="Harbor" />
            )}
            <h3>{picked?.title}</h3>
            {simulating && <progress aria-label="Estimating progress" />}
          </div>
        )}
        {phase === "search" && (
          <SearchStep
            suggestions={suggestions}
            changeType={(next) => {
              searchRequest.current++;
              selectType(next);
              setResults(null);
              setSearchError(null);
              setSearchState("idle");
            }}
            mediaType={mediaType}
            query={query}
            setQuery={(text) => {
              searchRequest.current++;
              setQuery(text);
              setResults(null);
              setSearchError(null);
              setSearchState("idle");
            }}
            results={results}
            state={searchState}
            error={searchError}
            onSearch={(title) => {
              const q = (title ?? query).trim();
              if (!q || searchState === "busy") return;
              if (title) setQuery(title);
              const request = ++searchRequest.current;
              setResults(null);
              setSearchState("busy");
              trackAnalyticsEvent({ event: "simulation_search_submitted" });
              api
                .mediaSearch(q, mediaType)
                .then((res) => {
                  if (request !== searchRequest.current) return;
                  setResults(res.results);
                  setSearchState("idle");
                })
                .catch((e) => {
                  if (request !== searchRequest.current) return;
                  if (e instanceof ApiError && e.status === 501) {
                    setSearchState("unavailable");
                  } else {
                    setSearchError(
                      toSaviError(e, {
                        component: "ui.addSimulationFlow",
                        code: "load_failed",
                      }),
                    );
                    setSearchState("error");
                  }
                });
            }}
            onPick={(hit) => {
              setPicked({ tmdbId: hit.tmdbId, title: hit.title });
              setSeasonNumber(1);
              setPhase("setup");
            }}
          />
        )}

        {phase === "setup" && (
          <SetupStep
            mediaType={mediaType}
            setup={setup}
            setupError={setupError}
            onRetry={() => setSetupAttempt((n) => n + 1)}
            seasonNumber={seasonNumber}
            setSeasonNumber={setSeasonNumber}
            defaultRuntime={defaultRuntime}
            setDefaultRuntime={setDefaultRuntime}
            reviewsPerDay={reviewsPerDay}
            setReviewsPerDay={(value) => {
              editedRates.current.reviews = true;
              setReviewsPerDay(value);
              setReviewsEstimated(false);
            }}
            reviewsEstimated={reviewsEstimated}
            viewMinutesPerDay={viewMinutesPerDay}
            setViewMinutesPerDay={(value) => {
              editedRates.current.minutes = true;
              setViewMinutesPerDay(value);
            }}
            watchGlossed={watchGlossed}
            setWatchGlossed={setWatchGlossed}
            hasKeys={hasKeys}
            onBack={prefill === null ? () => setPhase("search") : null}
            onRun={startRun}
          />
        )}

        {phase === "running" && run !== null && (
          <RunningStep
            mediaType={mediaType}
            run={run}
            title={picked?.title ?? ""}
            minutes={run.order.map(
              (n) =>
                setup?.episodes.find((e) => e.episodeNumber === n)
                  ?.runtimeMinutes ?? Number(defaultRuntime),
            )}
            updateMinutes={(durations) => {
              setSetup(
                (old) =>
                  old && {
                    ...old,
                    episodes: old.episodes.map((ep) => ({
                      ...ep,
                      runtimeMinutes:
                        durations.get(ep.episodeNumber) ?? ep.runtimeMinutes,
                    })),
                  },
              );
            }}
            lang={lang}
            simulating={simulating}
            simError={simError}
            retry={() => retry((n) => n + 1)}
            onUpload={(episode, file) => {
              if (
                simulatingRef.current ||
                runRef.current?.episodes[episode]?.status === "uploading"
              )
                return;
              const check = guardAccount(api);
              setUploadsConfirmed(false);
              apply({ type: "uploading", episode });
              void (async () => {
                try {
                  const content = await file.text();
                  if (!aliveRef.current) return;
                  check();
                  if (!content.trim())
                    throw Error("Choose a nonempty subtitle file.");
                  const payload = await api.parseSubtitles({
                    lang,
                    episodeNumber: episode,
                    fileName: file.name,
                    content,
                    ...(picked !== null && mediaType === "tv"
                      ? { tmdbId: picked.tmdbId, seasonNumber }
                      : {}),
                  });
                  if (!aliveRef.current) return;
                  check();
                  apply({ type: "uploaded", episode, payload });
                } catch (e) {
                  if (!aliveRef.current) return;
                  apply({
                    type: "failed",
                    episode,
                    fault: toSaviError(e, {
                      component: "ui.addSimulationFlow",
                      code: "save_failed",
                    }),
                  });
                }
              })();
            }}
            onRetry={(episode) => {
              apply({ type: "retry", episode });
              void drive();
            }}
            onResume={() => {
              apply({ type: "resume" });
              checkKeys();
              void drive();
            }}
            onConfirmUploads={() => setUploadsConfirmed(true)}
          />
        )}
      </ReadingDialog>
    </div>
  );
}

function SearchStep({
  suggestions,
  changeType,
  mediaType,
  query,
  setQuery,
  results,
  state,
  error,
  onSearch,
  onPick,
}: {
  mediaType: "tv" | "movie";
  suggestions: readonly ShowSimulationSummary[];
  changeType(value: "tv" | "movie"): void;
  query: string;
  setQuery(q: string): void;
  results: ShowSearchResult[] | null;
  state: "idle" | "busy" | "unavailable" | "error";
  error: SaviError | null;
  onSearch(title?: string): void;
  onPick(hit: ShowSearchResult): void;
}) {
  const isTv = mediaType === "tv";
  const { books } = useReadingSummaries();
  const lang = useAppLang();
  const relevant = suggestions.filter((s) => s.mediaType === mediaType);
  const items: ShowSearchResult[] =
    results ??
    (query.trim()
      ? []
      : relevant
          .filter(
            (s, i) =>
              relevant.findIndex((row) => row.tmdbId === s.tmdbId) === i,
          )
          .slice(0, 4)
          .map(({ tmdbId, title, posterUrl }) => ({
            tmdbId,
            title,
            posterUrl,
            year: null,
          })));

  const library = new Set<string>();
  if (isTv && !query.trim() && !results && items.length < 4) {
    for (const book of latestEpisodeReadings(books ?? [])) {
      const title = book.source?.showTitle?.trim();
      if (
        title &&
        !book.progress.archived &&
        matchesLanguage(book.lang, lang) &&
        !relevant.some((row) => row.title.trim() === title)
      )
        library.add(title);
      if (library.size + items.length >= 4) break;
    }
  }

  return (
    <div className="coast-title-search">
      <ChoiceGroup
        kind="filter"
        label="Search category"
        options={[
          { value: "tv", label: "Shows" },
          { value: "movie", label: "Movies" },
        ]}
        value={mediaType}
        onChange={changeType}
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSearch();
        }}
      >
        <Icon name="search" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={isTv ? "Show name" : "Film name"}
          placeholder={isTv ? "Search shows" : "Search movies"}
          autoFocus
          className={
            "min-w-0 flex-1 rounded-md border border-border bg-bg px-3 py-2 " +
            "text-sm text-text"
          }
        />
        <button
          type="submit"
          hidden={!query.trim()}
          disabled={state === "busy" || !query.trim()}
          className={
            "rounded-[10px] bg-accent px-3 py-2 text-sm font-medium " +
            "text-accent-ink disabled:opacity-50"
          }
        >
          {state === "busy" ? (
            <LoadingLabel>Searching…</LoadingLabel>
          ) : (
            "Search"
          )}
        </button>
      </form>

      {state === "unavailable" && (
        <p className="text-sm text-muted">
          {isTv ? "Show" : "Movie"} search isn't configured on this server.
        </p>
      )}
      {state === "error" && error !== null && <FaultNotice fault={error} />}
      {results !== null && results.length === 0 && state === "idle" && (
        <p className="text-sm text-muted">Nothing matched.</p>
      )}

      {(items.length > 0 || library.size > 0) && (
        <>
          <h3>{results ? "Search results" : "Try a title"}</h3>
          <ul>
            {items.map((hit, index) => (
              <li key={hit.tmdbId}>
                <button
                  type="button"
                  className="coast-sheet-row"
                  onClick={() => onPick(hit)}
                >
                  {hit.posterUrl ? (
                    <img src={hit.posterUrl} alt="" />
                  ) : (
                    <b data-coast-art="">
                      <Glyph name={index % 2 ? "Train" : "Harbor"} />
                    </b>
                  )}
                  <span>
                    {hit.title}
                    {hit.year ? (
                      <small>{hit.year}</small>
                    ) : !results ? (
                      <small>{isTv ? "Show" : "Movie"}</small>
                    ) : null}
                  </span>
                  {relevant.some((row) => row.tmdbId === hit.tmdbId) && (
                    <em>Added</em>
                  )}
                </button>
              </li>
            ))}
            {Array.from(library, (title, index) => (
              <li key={"library:" + title}>
                <button
                  type="button"
                  className="coast-sheet-row"
                  onClick={() => onSearch(title)}
                >
                  <b data-coast-art="">
                    <Glyph name={index % 2 ? "Market" : "Train"} />
                  </b>
                  <span>
                    {title}
                    <small>Search for this show from your library</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function RoutineRate({
  watch = false,
  value,
  change,
}: {
  watch?: boolean;
  value: string;
  change: (next: string) => void;
}) {
  const label = watch ? "Watching per day" : "Reviews per day";
  const min = watch ? 5 : 0;
  return (
    <div className="routine-rate">
      <label>
        {label}
        <input
          type="number"
          aria-label={watch ? "Watch minutes/day" : "Reviews/day"}
          required
          min={min}
          max={watch ? undefined : 500}
          step="any"
          value={value}
          onChange={(event) => change(event.target.value)}
        />
        {watch && <span>min</span>}
      </label>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={Math.max(watch ? 180 : 100, Number(value) || 0)}
        step={watch ? 5 : 1}
        value={value || min}
        onChange={(event) => change(event.target.value)}
      />
    </div>
  );
}

function SetupStep(props: {
  mediaType: "tv" | "movie";
  setup: MediaSetup | null;
  setupError: SaviError | null;
  onRetry(): void;
  seasonNumber: number;
  setSeasonNumber(n: number): void;
  defaultRuntime: string;
  setDefaultRuntime(n: string): void;
  reviewsPerDay: string;
  setReviewsPerDay(n: string): void;
  reviewsEstimated: boolean;
  viewMinutesPerDay: string;
  setViewMinutesPerDay(n: string): void;
  watchGlossed: boolean;
  setWatchGlossed(b: boolean): void;
  hasKeys: boolean | null;
  onBack: (() => void) | null;
  onRun(): void;
}) {
  const { setup, mediaType } = props;
  const isTv = mediaType === "tv";
  const missingRuntimes =
    setup?.episodes.filter((e) => e.runtimeMinutes === null).length ?? 0;
  const metaParts: ReactNode[] = [];
  if (setup !== null) {
    if (isTv) {
      metaParts.push(
        `${setup.episodes.length} ` +
          `episode${setup.episodes.length === 1 ? "" : "s"}`,
      );
    } else {
      // The design doc's own motivating comparison ("one film at 118
      // minutes") — a film's length belongs on the setup screen, where the
      // decision to simulate it gets made, not just on the finished
      // watchlist row. Falls back to the same editable default the missing-
      // runtime notice below offers, so the two never disagree.
      const runtime =
        setup.episodes[0]?.runtimeMinutes ?? Number(props.defaultRuntime);
      if (runtime >= 5 || setup.episodes[0]?.runtimeMinutes)
        metaParts.push(`${Math.round(runtime)} min`);
    }
    if (setup.rating !== null) {
      metaParts.push(
        <span className="inline-flex items-center gap-1">
          <Icon name="star" size={14} />
          {setup.rating.toFixed(1)}
        </span>,
      );
    }
    if (setup.genres.length > 0) metaParts.push(setup.genres.join(", "));
  }
  return (
    <form className="simulation-setup" onSubmit={(e) => e.preventDefault()}>
      {props.setupError !== null && (
        <>
          <FaultNotice fault={props.setupError} />
          <div className="flex flex-wrap gap-2">
            {props.onBack && (
              <button type="button" onClick={props.onBack}>
                Back
              </button>
            )}
            <button type="button" onClick={props.onRetry}>
              Retry
            </button>
          </div>
        </>
      )}
      {setup === null && props.setupError === null && (
        <p className="text-sm text-muted">
          <LoadingLabel>Loading {isTv ? "season" : "film"}…</LoadingLabel>
        </p>
      )}

      {setup !== null && (
        <>
          <div className="simulation-metadata text-sm">
            {metaParts.length > 0 && (
              <span className="text-muted">
                {metaParts.map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    {part}
                  </Fragment>
                ))}
              </span>
            )}

            {isTv && (
              <label className="simulation-season" data-testid="season-picker">
                Season
                <select
                  value={props.seasonNumber}
                  onChange={(e) =>
                    props.setSeasonNumber(Number(e.target.value))
                  }
                  className={
                    "rounded-md border border-border bg-surface px-2 py-1 " +
                    "text-text"
                  }
                >
                  {Array.from(
                    { length: Math.max(1, setup.seasonCount) },
                    (_, i) => i + 1,
                  ).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {missingRuntimes > 0 && (
            <label className="simulation-runtime">
              {isTv
                ? "Missing runtime per episode, in minutes"
                : "Estimated film length in minutes"}
              <input
                type="number"
                min={5}
                value={props.defaultRuntime}
                required
                step="any"
                onChange={(e) => props.setDefaultRuntime(e.target.value)}
              />
              <small>
                {isTv
                  ? "Use this length for episodes without a listed runtime."
                  : "Use this estimate if the film’s length is unavailable."}
              </small>
            </label>
          )}
          <fieldset className="simulation-rates">
            <legend>Your routine</legend>
            <RoutineRate
              watch
              value={props.viewMinutesPerDay}
              change={props.setViewMinutesPerDay}
            />
            <RoutineRate
              value={props.reviewsPerDay}
              change={props.setReviewsPerDay}
            />
            {props.reviewsEstimated && (
              <small>Estimated reviews. Adjust to your pace.</small>
            )}
            <label className="simulation-gloss">
              <span>
                Watch with glossing
                <small>Restudy unfamiliar words as they appear.</small>
              </span>
              <input
                type="checkbox"
                checked={props.watchGlossed}
                onChange={(e) => props.setWatchGlossed(e.target.checked)}
              />
            </label>
          </fieldset>

          {props.hasKeys === false && (
            <div
              className={
                "flex flex-wrap items-center gap-2 rounded-md border " +
                "border-border bg-bg p-3 text-sm text-muted"
              }
            >
              Fetching subtitles needs your OpenSubtitles API key.
              <button
                type="button"
                onClick={() => navigate({ page: "settings" })}
                className={
                  "rounded-md border border-border px-2 py-1 text-text " +
                  "hover:border-accent hover:text-accent"
                }
              >
                Add a key in Settings
              </button>
            </div>
          )}

          <div className="routine-actions">
            {props.onBack !== null && (
              <button
                type="button"
                onClick={props.onBack}
                className={
                  "rounded-[10px] border border-border px-3 py-2 text-sm " +
                  "text-muted hover:text-text"
                }
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity()) props.onRun();
              }}
              className={
                "rounded-[10px] bg-accent px-3 py-2 text-sm font-medium " +
                "text-accent-ink"
              }
            >
              Prepare subtitles
            </button>
          </div>
        </>
      )}
    </form>
  );
}

function RunningStep({
  title,
  minutes,
  updateMinutes,
  mediaType,
  run,
  lang,
  simulating,
  simError,
  retry,
  onUpload,
  onRetry,
  onResume,
  onConfirmUploads,
}: {
  mediaType: "tv" | "movie";
  title: string;
  minutes: number[];
  updateMinutes(durations: Map<number, number>): void;
  run: RunState;
  lang: string;
  simulating: boolean;
  retry(): void;
  simError: SaviError | null;
  onUpload(episode: number, file: File): void;
  onRetry(episode: number): void;
  onResume(): void;
  onConfirmUploads(): void;
}) {
  const isTv = mediaType === "tv";
  const [gaps, inspect] = useState(false);
  const [durations, edit] = useState<string[]>();
  const uploads = useRef(new Map<number, HTMLInputElement>());
  if (simulating) {
    return (
      <p role="status" className="text-sm text-muted">
        <LoadingLabel>Running the learning simulation…</LoadingLabel>
      </p>
    );
  }
  const missing = run.order.filter((n) =>
    ["needsUpload", "error"].includes(run.episodes[n].status),
  );
  const done = doneCount(run);
  const total = run.order.length;
  const remaining = total - done;
  const eta = etaMs(run.sampleMs, remaining);
  const fromYourFiles = cachedUploadEpisodes(run);
  const awaitingConfirm = done === total && fromYourFiles.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="forecast-preparing">
        <p>
          <Icon name="captions" size={18} /> You can supply your own subtitle
          file if a search fails.
        </p>
        <h3>
          {title}
          <small>
            {done} / {total}
          </small>
        </h3>
      </div>
      <div className="flex items-center justify-between text-sm text-muted">
        <span className="sr-only">
          {isTv
            ? `Fetching subtitles — ${done}/${total} ` +
              `episode${total === 1 ? "" : "s"}`
            : "Fetching the film's subtitles"}
        </span>
        {eta !== null && remaining > missing.length && run.halt === null && (
          <span>~{Math.max(1, Math.round(eta / 1000))}s left</span>
        )}
      </div>
      {/* Real progress: one full unit per completed episode. */}
      <div
        className="h-1.5 overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-label="Subtitle downloads"
        aria-valuemin={0}
        aria-valuemax={total || 1}
        aria-valuenow={done}
      >
        <div
          className={
            "h-full bg-accent transition-[width] " +
            "motion-reduce:transition-none"
          }
          style={{
            width: `${total === 0 ? 0 : Math.round((done / total) * 100)}%`,
          }}
        />
      </div>

      {run.halt?.kind === "noKey" && (
        <div
          className={
            "flex flex-wrap items-center gap-2 rounded-md border " +
            "border-danger/40 bg-bg p-3 text-sm"
          }
        >
          <span className="text-danger">No OpenSubtitles API key.</span>
          <button
            type="button"
            onClick={() => navigate({ page: "settings" })}
            className={
              "rounded-md border border-border px-2 py-1 text-text " +
              "hover:border-accent"
            }
          >
            Add one in Settings
          </button>
          <button
            type="button"
            onClick={onResume}
            className="text-muted underline"
          >
            I've added it — continue
          </button>
        </div>
      )}
      {run.halt?.kind === "quota" && (
        <div
          className={
            "flex flex-wrap items-center gap-2 rounded-md border " +
            "border-danger/40 bg-bg p-3 text-sm"
          }
        >
          <span className="text-danger">{faultHeadline(run.halt.fault)}</span>
          <button
            type="button"
            onClick={onResume}
            className="text-muted underline"
          >
            Added another key — continue
          </button>
        </div>
      )}

      {missing.length > 0 && (
        <button onClick={() => inspect(true)} className="coast-sheet-row">
          <Icon name="warning" />
          <span>
            Incomplete plan<small>{missing.length} missing</small>
          </span>
        </button>
      )}
      {durations && (
        <ReadingDialog title="Edit runtimes" onClose={() => edit(undefined)}>
          <form
            className="forecast-duration"
            onSubmit={(event) => {
              event.preventDefault();
              updateMinutes(
                new Map(run.order.map((n, i) => [n, Number(durations[i])])),
              );
              edit(undefined);
            }}
          >
            <p>
              Enter the length of each {isTv ? "episode" : "film"} in minutes.
            </p>
            {run.order.map((n, i) => (
              <label key={n}>
                {isTv ? "Episode " + n : "Movie"}
                <input
                  required
                  type="number"
                  min={1}
                  step="any"
                  value={durations[i]}
                  onChange={(event) => {
                    const next = [...durations];
                    next[i] = event.target.value;
                    edit(next);
                  }}
                />
              </label>
            ))}
            <button className="coast-sheet-done">Save runtimes</button>
          </form>
        </ReadingDialog>
      )}
      {gaps && (
        <ReadingDialog title="Incomplete plan" onClose={() => inspect(false)}>
          <p>Resolve each missing subtitle before estimating your progress.</p>
          {missing.map((n) => {
            const failed = run.episodes[n].status === "error";
            const name = isTv ? "Episode " + n : "Movie";
            return (
              <div key={n}>
                <button
                  type="button"
                  className="coast-sheet-row"
                  onClick={() => {
                    if (failed) {
                      inspect(false);
                      onRetry(n);
                    } else {
                      uploads.current.get(n)?.click();
                    }
                  }}
                >
                  <Icon name={failed ? "refresh" : "captions"} />
                  <span>
                    {name}
                    <small>
                      {failed ? "Retry subtitle search" : "Upload subtitles"}
                    </small>
                  </span>
                </button>
                {!failed && (
                  <input
                    hidden
                    ref={(input) => {
                      if (input) uploads.current.set(n, input);
                      else uploads.current.delete(n);
                    }}
                    aria-label={"Subtitles for " + name}
                    type="file"
                    accept={ACCEPT_SUBTITLES}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      inspect(false);
                      onUpload(n, file);
                    }}
                  />
                )}
              </div>
            );
          })}
          <button
            className="coast-sheet-row"
            onClick={() => {
              inspect(false);
              edit(minutes.map(String));
            }}
          >
            <Icon name="clock" />
            <span>Edit runtimes</span>
          </button>
          <button className="coast-sheet-done" onClick={() => inspect(false)}>
            Return to subtitles
          </button>
        </ReadingDialog>
      )}
      <ul className="forecast-lines flex flex-col gap-1 text-sm">
        {run.order.map((n, index) => {
          const ep = run.episodes[n];
          return (
            <li
              key={n}
              tabIndex={-1}
              id={"forecast-gap-" + n}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="forecast-track">
                <strong>{isTv ? "Episode " + n : "Movie"}</strong>
                <span data-ready={ep.status === "done"} data-status={ep.status}>
                  {ep.status === "done"
                    ? "Ready"
                    : ep.status === "needsUpload"
                      ? "Missing"
                      : ep.status === "error"
                        ? "Check file"
                        : "Preparing"}
                </span>
              </div>
              <small>
                {minutes[index]} {minutes[index] === 1 ? "minute" : "minutes"}
              </small>
              {ep.status === "uploading" && (
                <LoadingLabel>Reading file…</LoadingLabel>
              )}
              {ep.status === "pending" && (
                <span className="text-muted">queued</span>
              )}
              {ep.status === "fetching" && (
                <LoadingLabel>Fetching…</LoadingLabel>
              )}
              {ep.status === "done" && (
                <span className="inline-flex items-center gap-1 text-muted">
                  <Icon name="check" size={14} />
                  {doneSummary(ep.payload)}
                </span>
              )}
              {/* Your own file — from this run's upload or the server-side
                  cache of an earlier one. The 404 path can't surface these
                  (a cached file answers 200), so replacing it here is the
                  only way to correct a wrong upload from inside the app. */}
              {ep.status === "done" && ep.payload.source === "upload" && (
                <>
                  <span className="text-muted">
                    · your file
                    {ep.payload.subtitleFileName !== null &&
                      ` (${ep.payload.subtitleFileName})`}
                  </span>
                  <label
                    className={
                      "cursor-pointer rounded-md border border-border px-2 " +
                      "py-0.5 text-text hover:border-accent"
                    }
                  >
                    Replace
                    <input
                      type="file"
                      accept={ACCEPT_SUBTITLES}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file !== undefined) onUpload(n, file);
                      }}
                    />
                  </label>
                </>
              )}
              {(ep.status === "needsUpload" || ep.status === "error") && (
                <>
                  {ep.status === "needsUpload" && (
                    <button type="button" onClick={() => onRetry(n)}>
                      Retry
                    </button>
                  )}
                  <label
                    className={
                      "cursor-pointer rounded-md border border-border px-2 " +
                      "py-0.5 text-text hover:border-accent"
                    }
                  >
                    Upload {lang.toUpperCase()} subtitles
                    <input
                      type="file"
                      accept={ACCEPT_SUBTITLES}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file !== undefined) onUpload(n, file);
                      }}
                    />
                  </label>
                </>
              )}
              {ep.status === "error" && (
                <>
                  <span className="text-danger" title={ep.fault.toText()}>
                    {faultHeadline(ep.fault)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRetry(n)}
                    className={
                      "rounded-md border border-border px-2 py-0.5 text-text " +
                      "hover:border-accent"
                    }
                  >
                    retry
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>

      {awaitingConfirm && (
        <div
          className={
            "flex flex-wrap items-center gap-3 rounded-md border " +
            "border-border " +
            "bg-bg p-3 text-sm"
          }
        >
          <span className="text-muted">
            {!isTv
              ? "This film uses subtitles you uploaded."
              : fromYourFiles.length === 1
                ? `Episode ${fromYourFiles[0]} uses subtitles you uploaded.`
                : fromYourFiles.length === total
                  ? `All ${total} episodes use subtitles you uploaded.`
                  : `Episodes ${fromYourFiles.join(", ")} use subtitles you ` +
                    `uploaded.`}{" "}
            {isTv
              ? "Wrong file? Replace it above — Soak remembers the last one " +
                "you gave it."
              : "Wrong file? Replace it above."}
          </span>
          <button
            type="button"
            onClick={onConfirmUploads}
            className={
              "rounded-md border border-accent px-3 py-1 text-accent " +
              "hover:bg-accent-dim"
            }
          >
            Start simulation
          </button>
        </div>
      )}
      {simError !== null && (
        <>
          <FaultNotice fault={simError} />
          <button className="coast-sheet-done" onClick={retry}>
            Try again
          </button>
        </>
      )}
    </div>
  );
}
