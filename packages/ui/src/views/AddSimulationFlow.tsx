import { useTitleSearch } from "./simulation/useTitleSearch";
import { guardAccount } from "../lib/accountSubject";
import { Glyph } from "../coast/studio/Glyph";
import { useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import {
  cachedUploadEpisodes,
  initialRun,
  nextPending,
  payloads,
  runReducer,
  type RunEvent,
  type RunState,
} from "../lib/addSimFlow";
import { trackAnalyticsEvent } from "../lib/analytics";
import { ApiError } from "../lib/api";
import { toSaviError, type SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import type { ShowSimulationDetail, ShowSimulationSummary } from "../lib/types";
import ReadingDialog from "./ReadingDialog";
import {
  type Phase,
  type MediaSetup,
  FALLBACK_RUNTIME_MIN,
} from "./simulation/session";
import { SearchStep, type CatalogChoices } from "./simulation/SearchStep";
import { SetupStep } from "./simulation/SetupStep";
import { RunningStep } from "./simulation/RunningStep";
import "../coast/viewing.css";
import "./simulationSetup.css";

interface Props {
  catalog?: CatalogChoices;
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

export default function AddSimulationFlow({
  catalog,
  mediaType: initialType,
  suggestions = [],
  prefill,
  onClose,
  onDone,
}: Props) {
  const lang = useAppLang();
  const search = useTitleSearch(initialType);
  const { mediaType } = search;
  const [phase, setPhase] = useState<Phase>(
    prefill !== null ? "setup" : "search",
  );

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
            catalog={catalog}
            {...search}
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
            onBack={
              prefill === null
                ? () => {
                    setPicked(null);
                    setPhase("search");
                  }
                : null
            }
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
