// The media selector (SV-30; split into Shows/Movies sub-tabs at SV-48): a
// watchlist of simulated shows and films — how much vocabulary each would
// teach, how comprehensible it is, how fast it talks — with sort/filter and
// an add-simulation flow. Everything reads from the cloud; the daemon plays
// no part here.

import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import { navigate, type MediaTab } from "../lib/navigation";
import {
  allGenres,
  DEFAULT_WPM_THRESHOLD,
  NO_FILTERS,
  sortAndFilter,
  watchedShows,
  wpmThreshold,
  type SimFilters,
  type SimSort,
  type SimSortKey,
  type WpmThreshold,
} from "../lib/showSim";
import { useShowLibrary } from "../lib/showLibrary";
import type { ShowSimulationSummary } from "../lib/types";
import AddSimulationFlow from "./AddSimulationFlow";
import PageHeader from "./PageHeader";
import SettingsGroup from "./SettingsGroup";
import SimulationRow from "./SimulationRow";
import FaultNotice from "./FaultNotice";

const SORT_LABELS: Record<SimSortKey, string> = {
  gainPerHour: "Gain per hour",
  knownRatio: "Known words",
  wordsPerMinute: "Speaking speed",
  rating: "Rating",
};

const TAB_LABELS: Record<MediaTab, string> = {
  shows: "Shows",
  movies: "Movies",
};

interface Props {
  tab: MediaTab;
}

export default function MediaPage({ tab }: Props) {
  const lang = useAppLang();
  const library = useShowLibrary();
  const [sims, setSims] = useState<ShowSimulationSummary[] | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [sort, setSort] = useState<SimSort>({
    key: "gainPerHour",
    dir: "desc",
  });
  const [filters, setFilters] = useState<SimFilters>(NO_FILTERS);
  const [wpm, setWpm] = useState<WpmThreshold>({
    thresholdWpm: DEFAULT_WPM_THRESHOLD,
    isDefault: true,
    basis: "default",
  });
  const [flow, setFlow] = useState<{
    open: boolean;
    prefill: ShowSimulationSummary | null;
  }>({
    open: false,
    prefill: null,
  });

  // The add-simulation panel belongs to the tab it was opened on, so a tab
  // switch closes it. Without this the panel survived the switch while
  // `mediaType` flipped underneath it: a picked film relabelled itself as a
  // season, refetched its movie tmdbId as a TV season (a different title
  // entirely), and a run finishing after the switch would have persisted a
  // film as a TV row. A re-run's `prefill` is a row from the old tab too, so
  // it goes with it.
  //
  // Adjusted during render rather than in an effect (React's documented
  // "adjusting state when a prop changes" pattern): child effects run before
  // the parent's, so an effect here would let the flow fire that wrong-media
  // fetch first and only then be unmounted. Re-rendering before commit means
  // the wrong-`mediaType` tree is never handed to a single effect.
  const [flowTab, setFlowTab] = useState(tab);
  if (flowTab !== tab) {
    setFlowTab(tab);
    setFilters(NO_FILTERS);
    if (flow.open) setFlow({ open: false, prefill: null });
  }

  const latestLoad = useRef(0);
  const load = useCallback(() => {
    const request = ++latestLoad.current;
    setError(null);
    api
      .listSimulations(lang)
      .then((res) => {
        if (request === latestLoad.current) setSims(res.simulations);
      })
      .catch((e) => {
        if (request === latestLoad.current)
          setError(
            toSaviError(e, {
              component: "ui.mediaPage",
              code: "watchlist_unloadable",
            }),
          );
      });
  }, [lang]);

  useEffect(() => {
    setSims(null);
    load();
    return () => {
      latestLoad.current++;
    };
  }, [load]);

  // The dynamic speech-speed threshold (spec: 120% of the speed the user
  // demonstrably handles, default 120 WPM until data exists). Best evidence
  // first: measured watch+relisten speech from the engagement report (SV-30);
  // else the simulated WPM of watched shows, mapped through the library and
  // the poster cache's tmdbId. Entirely best-effort: any gap in the chain
  // just leaves the default in place.
  useEffect(() => {
    if (sims === null || sims.length === 0) return;
    let alive = true;
    (async () => {
      try {
        const now = Date.now();
        const report = await api.engagementStats({
          lang,
          fromMs: now - 60 * 86_400_000,
          toMs: now,
        });
        // The poster round-trips only serve the simulated fallback — skip
        // them when measured speech will decide anyway.
        const measured = wpmThreshold(sims, new Set(), report.speech);
        if (measured.basis === "measured") {
          if (alive) setWpm(measured);
          return;
        }
        const watched = watchedShows(report.topSources, library.episodes);
        if (watched.length === 0) return;
        const tmdbIds = new Set<number>();
        await Promise.all(
          watched.slice(0, 12).map(async ({ key, label }) => {
            try {
              const poster = await api.showPoster(key, label);
              if (poster.tmdbId !== null) tmdbIds.add(poster.tmdbId);
            } catch {
              /* best-effort */
            }
          }),
        );
        if (alive) setWpm(wpmThreshold(sims, tmdbIds, report.speech));
      } catch {
        /* stays at the default */
      }
    })();
    return () => {
      alive = false;
    };
  }, [lang, sims, library.episodes]);

  // The wpm threshold and the "loading"/error states read the FULL watchlist
  // — speaking speed is a property of what the user watches generally, not
  // of whichever tab happens to be open. Only the visible list, its
  // sort/filter controls, and the empty state are scoped to the active tab.
  const tabMediaType: "tv" | "movie" = tab === "movies" ? "movie" : "tv";
  const tabSims =
    sims !== null ? sims.filter((s) => s.mediaType === tabMediaType) : null;
  const simulateLabel =
    tabMediaType === "movie" ? "Simulate a film" : "Simulate a show";

  const genres = tabSims !== null ? allGenres(tabSims) : [];
  const visible = tabSims !== null ? sortAndFilter(tabSims, sort, filters) : [];
  const filtering =
    filters !== NO_FILTERS &&
    tabSims !== null &&
    visible.length !== tabSims.length;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title="Media"
        actions={
          <>
            <button
              type="button"
              onClick={() => setExplainerOpen((open) => !open)}
              aria-expanded={explainerOpen}
              aria-controls="media-explainer"
              aria-label="What is a simulation?"
              title="What is a simulation?"
              className={
                "flex min-h-11 min-w-11 items-center justify-center " +
                "rounded-[10px] border border-border text-muted " +
                "transition-colors hover:border-accent hover:text-accent"
              }
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                width={18}
                height={18}
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5" />
                <path d="M12 8h.01" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setFlow({ open: true, prefill: null })}
              className={
                "rounded-[10px] bg-accent px-3 py-2 text-sm font-medium " +
                "text-accent-ink transition-opacity hover:opacity-90"
              }
            >
              {simulateLabel}
            </button>
          </>
        }
      />

      {/* The Shows/Movies sub-tabs — mirrors the Stats page's section nav. */}
      <nav
        className="flex gap-1 border-b border-border"
        aria-label="Media sections"
      >
        {(["shows", "movies"] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() =>
              navigate({ page: "media", tab: id }, { replace: true })
            }
            aria-current={tab === id ? "true" : undefined}
            className={
              "-mb-px min-h-11 border-b-2 px-4 text-[15px] transition-colors " +
              (tab === id
                ? "border-accent text-accent"
                : "border-transparent text-muted hover:text-text")
            }
          >
            {TAB_LABELS[id]}
          </button>
        ))}
      </nav>

      {explainerOpen && <SimulationExplainer mediaType={tabMediaType} />}

      {flow.open && (
        <AddSimulationFlow
          mediaType={tabMediaType}
          prefill={flow.prefill}
          onClose={() => setFlow({ open: false, prefill: null })}
          onDone={() => {
            setFlow({ open: false, prefill: null });
            load();
          }}
        />
      )}

      {error !== null && (
        <div
          className={
            "rounded-card border border-border bg-surface p-4 text-sm " +
            "text-danger"
          }
        >
          <FaultNotice fault={error} />
          <button type="button" onClick={load} className="ml-2 underline">
            Retry
          </button>
        </div>
      )}

      {sims === null && error === null && (
        <p className="text-sm text-muted">Loading…</p>
      )}

      {tabSims !== null && tabSims.length === 0 && !flow.open && (
        <div
          className={
            "flex flex-col items-center gap-3 rounded-card border " +
            "border-dashed border-border bg-surface p-10 text-center"
          }
        >
          <p className="text-[15px] text-text">Nothing simulated yet.</p>
          <p className="max-w-md text-sm text-muted">
            {tabMediaType === "movie"
              ? "Pick a film, and Savi will run your current vocabulary " +
                "through its subtitles — predicting how much you'd " +
                "understand, how many words you'd gain per hour, and how " +
                "fast it talks."
              : "Pick a show and season, and Savi will run your current " +
                "vocabulary through its subtitles — predicting how much " +
                "you'd understand, how many words you'd gain per hour, and " +
                "how fast it talks."}
          </p>
          <button
            type="button"
            onClick={() => setFlow({ open: true, prefill: null })}
            className={
              "rounded-[10px] bg-accent px-3 py-2 text-sm font-medium " +
              "text-accent-ink"
            }
          >
            {simulateLabel}
          </button>
        </div>
      )}

      {tabSims !== null && tabSims.length > 0 && (
        <>
          <SettingsGroup title="Sort and filter" icon="sliders">
            <SortFilterBar
              sort={sort}
              onSort={setSort}
              filters={filters}
              onFilters={setFilters}
              genres={genres}
            />
          </SettingsGroup>
          {filtering && (
            <p className="-mt-4 text-xs text-muted">
              {visible.length} of {tabSims.length} shown.{" "}
              <button
                type="button"
                className="min-h-11 px-2 text-accent"
                onClick={() => setFilters(NO_FILTERS)}
              >
                Clear filters
              </button>
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {visible.map((sim) => (
              <SimulationRow
                key={sim.id}
                sim={sim}
                wpm={wpm}
                onDeleted={(id) =>
                  setSims((s) => s?.filter((x) => x.id !== id) ?? null)
                }
                onRerun={(target) => setFlow({ open: true, prefill: target })}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** What "simulate" means, in the user's terms.
 *
 *  Inline disclosure rather than a modal or a `title=` tooltip: the house rule
 *  is no modals (see SimulationRow), a native tooltip is unreachable on touch,
 *  and this is several sentences of genuine explanation rather than a label.
 *
 *  The claims here are the ones docs/show-simulation.md and simulate.rs
 *  actually support — a day-by-day FSRS run over the season's real subtitles
 *  against a reviews-only counterfactual. It says "predicts" and names its
 *  assumptions, because the numbers are a forecast about a deck that is still
 *  moving, and overselling them is the sort of ease-of-effort claim the brand
 *  deliberately avoids. */
// Exported for direct render-testing (SV-48) — MediaPage itself needs
// several network mocks (listSimulations, engagementStats, the poster
// round-trip) just to reach the point where this renders, and the copy fix
// under test doesn't depend on any of that.
export function SimulationExplainer({
  mediaType,
}: {
  mediaType: "tv" | "movie";
}) {
  const isMovie = mediaType === "movie";
  const unit = isMovie ? "film" : "season";
  const sourceWord = isMovie ? "the film's" : "the season's";
  const taughtBy = isMovie
    ? "words the film taught you"
    : "words the show taught you";
  const segmentPhrase = isMovie ? "scene by scene" : "episode by episode";
  return (
    <section
      id="media-explainer"
      className={
        "flex flex-col gap-3 rounded-card border border-border bg-surface " +
        "p-4 text-sm text-muted"
      }
    >
      <p>
        A simulation answers one question:{" "}
        <span className="text-text">
          what would this {unit} actually teach me?
        </span>{" "}
        Savi fetches {sourceWord} real subtitles and runs your current
        vocabulary through them, {segmentPhrase}, day by day.
      </p>
      <p>
        It runs the same spaced-repetition model your reviews use, twice — once
        for watching plus reviewing, once for reviewing alone. Comparing the two
        is what separates {taughtBy} from words you would have learned anyway.
      </p>
      <ul className="flex flex-col gap-1.5">
        <li>
          <span className="text-text">Words/h gained</span> — words that reach
          lasting recall within about two months of watching, beyond what your
          reviews alone would have taught, per hour of screen time.
        </li>
        <li>
          <span className="text-text">% known</span> — how much of the dialogue
          you would follow today, without help.
        </li>
        <li>
          <span className="text-text">Speaking speed</span> — words per minute,
          flagged when a {unit} talks faster than you have handled comfortably
          before.
        </li>
        <li>
          <span className="text-text">Seeded</span> —{" "}
          {isMovie
            ? "new words the film would put"
            : "new words the show would put"}{" "}
          into your review queue.
        </li>
      </ul>
      <p>
        It is a <span className="text-text">forecast, not a promise</span>: it
        assumes the review and viewing minutes you set, and your vocabulary
        keeps moving underneath it. Re-run a simulation and the numbers will
        have shifted.
      </p>
      <p>
        Subtitles come from OpenSubtitles, so a {unit} needs an API key in
        Settings; {isMovie ? "a film" : "episodes"} it does not carry can be
        uploaded by hand.
      </p>
    </section>
  );
}

function SortFilterBar({
  sort,
  onSort,
  filters,
  onFilters,
  genres,
}: {
  sort: SimSort;
  onSort(sort: SimSort): void;
  filters: SimFilters;
  onFilters(filters: SimFilters): void;
  genres: string[];
}) {
  const numeric = (value: string): number | null => {
    const parsed = Number(value);
    return value.trim() === "" || Number.isNaN(parsed) ? null : parsed;
  };

  return (
    <div className="media-filters">
      <div className="media-sort">
        <label htmlFor="media-sort-key">Sort by</label>
        <select
          id="media-sort-key"
          value={sort.key}
          onChange={(e) =>
            onSort({ ...sort, key: e.target.value as SimSortKey })
          }
          className={
            "rounded-md border border-border bg-surface px-2 py-1 text-text"
          }
        >
          {(Object.keys(SORT_LABELS) as SimSortKey[]).map((key) => (
            <option key={key} value={key}>
              {SORT_LABELS[key]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() =>
            onSort({ ...sort, dir: sort.dir === "desc" ? "asc" : "desc" })
          }
          title={sort.dir === "desc" ? "Highest first" : "Lowest first"}
          aria-label={
            sort.dir === "desc" ? "Sort lowest first" : "Sort highest first"
          }
          className="rounded-md border border-border px-2 py-1 text-text"
        >
          {sort.dir === "desc" ? "↓" : "↑"}
        </button>
      </div>

      {genres.length > 0 && (
        <label className="flex items-center gap-1.5 text-muted">
          Genre
          <select
            value={filters.genres[0] ?? ""}
            onChange={(e) =>
              onFilters({
                ...filters,
                genres: e.target.value === "" ? [] : [e.target.value],
              })
            }
            className={
              "rounded-md border border-border bg-surface px-2 py-1 text-text"
            }
          >
            <option value="">any</option>
            {genres.map((genre) => (
              <option key={genre} value={genre}>
                {genre}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex items-center gap-1.5 text-muted">
        Minimum known (%)
        <input
          type="number"
          min={0}
          max={100}
          placeholder="—"
          value={
            filters.minKnownRatio === null
              ? ""
              : Math.round(filters.minKnownRatio * 100)
          }
          onChange={(e) => {
            const pct = numeric(e.target.value);
            onFilters({
              ...filters,
              minKnownRatio: pct === null ? null : pct / 100,
            });
          }}
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>

      <label className="flex items-center gap-1.5 text-muted">
        Maximum words/min
        <input
          type="number"
          min={0}
          placeholder="—"
          value={filters.maxWpm ?? ""}
          onChange={(e) =>
            onFilters({ ...filters, maxWpm: numeric(e.target.value) })
          }
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>

      <label className="flex items-center gap-1.5 text-muted">
        Minimum rating
        <input
          type="number"
          min={0}
          max={10}
          step={0.5}
          placeholder="—"
          value={filters.minRating ?? ""}
          onChange={(e) =>
            onFilters({ ...filters, minRating: numeric(e.target.value) })
          }
          className={
            "w-16 rounded-md border border-border bg-surface px-2 py-1 " +
            "text-text"
          }
        />
      </label>
    </div>
  );
}
