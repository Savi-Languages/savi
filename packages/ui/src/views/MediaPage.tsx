import ChoiceGroup from "../coast/ChoiceGroup";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import "../coast/forecast.css";
import LoadingLabel from "./LoadingLabel";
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

import SimulationRow from "./SimulationRow";
import FaultNotice from "./FaultNotice";

const SORT_LABELS: Record<SimSortKey, string> = {
  gainPerHour: "Gain per hour",
  knownRatio: "Known words",
  wordsPerMinute: "Speaking speed",
  rating: "Rating",
};

const MEDIA_OPTIONS = [
  { value: "shows", label: "Shows" },
  { value: "movies", label: "Movies" },
] as const;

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
  const [draft, change] = useState<{
    sort: SimSort;
    filters: SimFilters;
    gain: number;
  }>();
  const [gain, setGain] = useState(0);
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
    setGain(0);
    change(undefined);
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
  const genres = tabSims !== null ? allGenres(tabSims) : [];
  const visible =
    tabSims !== null
      ? sortAndFilter(tabSims, sort, filters).filter(
          (x) => x.gainPerHour >= gain,
        )
      : [];
  const filtering =
    gain > 0 ||
    filters.genres.length > 0 ||
    filters.minRating !== null ||
    filters.minKnownRatio !== null ||
    filters.maxWpm !== null;

  return (
    <div className="forecast-shelf">
      <div className="forecast-heading">
        <h2>Your forecasts</h2>
        <button
          type="button"
          aria-label="New forecast"
          onClick={() => setFlow({ open: true, prefill: null })}
        >
          <Icon name="plus" />
          <span>New forecast</span>
        </button>
      </div>
      <div className="forecast-tools">
        <ChoiceGroup
          kind="navigation"
          label="Media sections"
          options={MEDIA_OPTIONS}
          value={tab}
          onChange={(id) =>
            navigate({ page: "media", tab: id }, { replace: true })
          }
        />
        <button
          type="button"
          aria-label="Sort and filter"
          aria-haspopup="dialog"
          data-filtered={filtering}
          onClick={() => change({ sort, filters, gain })}
        >
          <Icon name="sliders" />
        </button>
      </div>
      <div className="forecast-summary">
        <span>
          {filtering && tabSims && (
            <>
              <span role="status">
                {visible.length} of {tabSims.length} shown
              </span>{" "}
              ·{" "}
            </>
          )}
          {SORT_LABELS[sort.key]}
          {sort.dir === "asc" && " ↑"}
        </span>
        {filtering ? (
          <button
            type="button"
            onClick={() => {
              setFilters(NO_FILTERS);
              setGain(0);
            }}
          >
            Clear filters
          </button>
        ) : (
          <button type="button" onClick={() => setExplainerOpen(true)}>
            How forecasts work <Icon name="info" size={16} />
          </button>
        )}
      </div>

      {explainerOpen && (
        <ReadingDialog
          title="How forecasts work"
          onClose={() => setExplainerOpen(false)}
          footer={
            <button
              className="coast-sheet-done"
              onClick={() => {
                setExplainerOpen(false);
                setFlow({ open: true, prefill: null });
              }}
            >
              <Icon name="search" /> Find a title
            </button>
          }
        >
          <SimulationExplainer mediaType={tabMediaType} />
        </ReadingDialog>
      )}
      {draft && (
        <ReadingDialog
          title="Sort and filter"
          onClose={() => change(undefined)}
          footer={
            <div className="forecast-actions">
              <button
                onClick={() =>
                  change({
                    sort: { key: "gainPerHour", dir: "desc" },
                    filters: NO_FILTERS,
                    gain: 0,
                  })
                }
              >
                Reset
              </button>
              <button
                className="coast-sheet-done"
                onClick={() => {
                  setSort(draft.sort);
                  setFilters(draft.filters);
                  setGain(draft.gain);
                  change(undefined);
                }}
              >
                Show results
              </button>
            </div>
          }
        >
          <SortFilterBar
            sort={draft.sort}
            onSort={(sort) => change({ ...draft, sort })}
            filters={draft.filters}
            onFilters={(filters) => change({ ...draft, filters })}
            genres={genres}
          />
          <label className="gain-limit">
            Minimum gains <span>{draft.gain} words/h</span>
            <input
              type="range"
              aria-label="Minimum gains"
              aria-valuetext={draft.gain + " words per hour"}
              min={0}
              max={Math.max(
                60,
                ...(tabSims ?? []).map((s) => Math.ceil(s.gainPerHour)),
              )}
              value={draft.gain}
              onChange={(e) =>
                change({ ...draft, gain: Number(e.target.value) })
              }
            />
          </label>
        </ReadingDialog>
      )}

      {flow.open && (
        <AddSimulationFlow
          suggestions={sims ?? []}
          mediaType={tabMediaType}
          prefill={flow.prefill}
          onClose={() => setFlow({ open: false, prefill: null })}
          onDone={(detail) => {
            if (detail.mediaType !== tabMediaType) {
              const tab = detail.mediaType === "tv" ? "shows" : "movies";
              navigate({ page: "media", tab }, { replace: true });
            }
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
        <p className="text-sm text-muted">
          <LoadingLabel>Loading…</LoadingLabel>
        </p>
      )}

      {tabSims !== null && tabSims.length === 0 && !flow.open && (
        <div
          className={
            "flex flex-col items-center gap-3 rounded-card border " +
            "border-dashed border-border bg-surface p-10 text-center"
          }
        >
          <p className="text-[15px] text-text">
            {tabMediaType === "movie" ? "No films yet" : "No shows yet"}
          </p>
          <p className="max-w-md text-sm text-muted">
            {tabMediaType === "movie" ? "Choose a film" : "Choose a season"} to
            estimate how much you'd understand and how many words you'd learn.
          </p>
        </div>
      )}

      {tabSims !== null && tabSims.length > 0 && (
        <>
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
    <section id="media-explainer">
      <p>
        Soak compares two possible routines, one with watching and one with
        reviews alone.
      </p>
      <ul>
        <li className="coast-sheet-row">
          <Icon name="stats" />
          <span>
            Words gained per hour
            <small>
              Additional words predicted to last about two months per hour of
              screen time.
            </small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="book" />
          <span>
            Words known
            <small>
              The share of the dialogue you could follow today without help.
            </small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="headphones" />
          <span>
            Speaking pace
            <small>Words per minute compared with your usual pace.</small>
          </span>
        </li>
        <li className="coast-sheet-row">
          <Icon name="cards" />
          <span>
            New words
            <small>
              Expected additions to your review queue from watching.
            </small>
          </span>
        </li>
      </ul>
      <details>
        <summary>Forecast assumptions and subtitle sources</summary>
        <p>
          Ask “what would this {unit} actually teach me?” Soak fetches{" "}
          {sourceWord} real subtitles and checks your vocabulary,
          {segmentPhrase}.
        </p>
        <p>
          Your review schedule, viewing time and current vocabulary affect the
          estimate. Running the same review model twice isolates {taughtBy}.
        </p>
        <p>
          We flag when a {unit} talks faster than you have comfortably followed
          before. The queue estimate counts new words the{" "}
          {isMovie ? "film" : "show"} would put into review.
        </p>
        <p>
          To get subtitles from OpenSubtitles, a {unit} needs an API key in
          Settings. You can upload subtitles for{" "}
          {isMovie ? "a film" : "episodes"} it does not carry.
        </p>
      </details>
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
