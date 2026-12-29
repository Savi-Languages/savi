import ChoiceGroup from "../coast/ChoiceGroup";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { toSaviError, type SaviError } from "../lib/saviError";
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
  type WpmThreshold,
} from "../lib/showSim";
import { useShowLibrary } from "../lib/showLibrary";
import type { ShowSimulationSummary } from "../lib/types";
import AddSimulationFlow from "./AddSimulationFlow";
import SimulationRow from "./SimulationRow";
import FaultNotice from "./FaultNotice";
import {
  MEDIA_OPTIONS,
  SORT_LABELS,
  SortFilterBar,
} from "./media/SortFilterBar";
import { SimulationExplainer } from "./media/SimulationExplainer";
import "../coast/forecast.css";
export { SimulationExplainer } from "./media/SimulationExplainer";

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
