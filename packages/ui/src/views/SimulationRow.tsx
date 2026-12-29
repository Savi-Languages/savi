import ReadingDialog from "./ReadingDialog";
import { Glyph } from "../coast/studio/Glyph";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useState, type ReactNode } from "react";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import { hasPace, formatRuntime, type WpmThreshold } from "../lib/showSim";
import { generatedTile } from "../lib/showTile";
import type { ShowSimulationDetail, ShowSimulationSummary } from "../lib/types";
import type { SeasonTargets } from "../lib/targets";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";
import { DeleteSimulationButton } from "./DeleteSimulationButton";
import { SimulationDetails } from "./SimulationDetails";
import { knownPctClass, wpmClass } from "./simulationMetricClasses";
import "./simulationRow.css";

export { knownPctClass } from "./simulationMetricClasses";

interface Props {
  sim: ShowSimulationSummary;
  wpm: WpmThreshold;
  onDeleted(id: string): void;
  /** Re-open the setup flow prefilled for this show+season. */
  onRerun(sim: ShowSimulationSummary): void;
}

/** The season/film chip text (SV-48): `"S<n>"` for a TV season, `"Film"`
 *  when there is no season — a movie simulation has `seasonNumber: null`,
 *  and rendering that unconditionally as `S${sim.seasonNumber}` produced a
 *  bare "Snull" chip. */
export function seasonLabel(seasonNumber: number | null): string {
  return seasonNumber !== null ? `S${seasonNumber}` : "Film";
}

export default function SimulationRow({ sim, wpm, onDeleted, onRerun }: Props) {
  const [targets, setTargets] = useState<SeasonTargets | null>(null);
  const [targetEpisode, setTargetEpisode] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [loaded, setDetail] = useState<ShowSimulationDetail | null>(null);
  const [detailError, setDetailError] = useState<SaviError | null>(null);
  const [attempt, retry] = useState(0);
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  // Re-running a simulation updates its timestamp and reuses the row ID.
  const detail =
    loaded?.id === sim.id && loaded.createdAtMs === sim.createdAtMs
      ? loaded
      : null;

  useEffect(() => {
    let alive = true;
    const token = api.token;
    setTargets(null);
    setTargetEpisode(null);
    if (sim.mediaType !== "tv" || sim.seasonNumber === null) return;
    api
      .getJson<SeasonTargets>(
        `/v2/shows/${sim.tmdbId}/season/${sim.seasonNumber}/targets` +
          `?lang=${encodeURIComponent(sim.lang)}`,
      )
      .then((result) => {
        if (alive && api.token === token) setTargets(result);
      })
      .catch(() => {
        /*
         * Optional cached preview; no error or provider work on the watchlist.
         */
      });
    return () => {
      alive = false;
    };
  }, [sim.tmdbId, sim.seasonNumber, sim.mediaType, sim.lang]);

  // The distribution loads on first expand — the list read stays light.
  useEffect(() => {
    if (!open || detail !== null) return;
    let alive = true;
    const token = api.token;
    setDetailError(null);
    api
      .getSimulation(sim.id)
      .then((d) => alive && api.token === token && setDetail(d))
      .catch(
        (e) =>
          alive &&
          api.token === token &&
          setDetailError(
            toSaviError(e, {
              component: "ui.simulationRow",
              code: "simulation_unloadable",
            }),
          ),
      );
    return () => {
      alive = false;
    };
  }, [open, detail, sim.id, sim.createdAtMs, attempt]);

  const tile = generatedTile(`tmdb:${sim.tmdbId}`, sim.title);
  const tooFast = hasPace(sim) && sim.wordsPerMinute > wpm.thresholdWpm;
  const knownPct = Math.round(sim.knownRatio * 100);

  return (
    <li className="rounded-card border border-border bg-surface">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="simulation-summary w-full text-left hover:bg-surface-2"
      >
        {/* Poster: the persisted CDN URL, else the deterministic tile. */}
        {sim.posterUrl && sim.posterUrl !== failedPoster ? (
          <img
            src={sim.posterUrl}
            onError={() => setFailedPoster(sim.posterUrl)}
            alt=""
            className="h-16 w-full rounded-md object-cover"
            loading="lazy"
          />
        ) : (
          <span
            aria-hidden
            style={{ background: tile.background }}
            className={
              "flex h-16 w-full items-center justify-center " +
              "rounded-md text-lg font-semibold text-on-art"
            }
          >
            {tile.initials}
          </span>
        )}

        <span className="min-w-0">
          <span className="simulation-title block font-semibold text-text">
            {sim.title}
          </span>
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm text-muted">
              {seasonLabel(sim.seasonNumber)}
            </span>
            {/* Part of the row's IDENTITY, not a metric: a season can appear
                twice, once per glossing choice, and the two answer different
                questions. It also changes what the known-% means — glossed
                shows are ~fully comprehensible so the number reads as
                cognitive load; unglossed shows stand or fall on it. Hence the
                title line rather than the stats line. */}
            <span
              className={
                "rounded-full px-2 py-0.5 text-xs " +
                (sim.watchGlossed
                  ? "bg-accent-dim text-accent"
                  : "border border-border text-muted")
              }
            >
              {sim.watchGlossed ? "glossed" : "unglossed"}
            </span>
            {sim.rating !== null && (
              <span
                className={"inline-flex items-center gap-1 text-sm text-muted"}
              >
                <Icon name="star" size={14} />
                {sim.rating.toFixed(1)}
              </span>
            )}
          </span>
          <span
            className={
              "mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted"
            }
          >
            <span>{formatRuntime(sim.totalRuntimeMinutes)}</span>
            {sim.mediaType === "tv" && (
              <>
                <span aria-hidden>·</span>
                <span>
                  {sim.episodeCount}{" "}
                  {sim.episodeCount === 1 ? "episode" : "episodes"}
                </span>
              </>
            )}
          </span>
        </span>

        <span className="simulation-metrics">
          <SimulationMetric label="Words gained/h" valueClassName="text-accent">
            {sim.gainPerHour.toFixed(1)}
          </SimulationMetric>
          <SimulationMetric
            label="Words known"
            valueClassName={knownPctClass(sim.knownRatio)}
          >
            {knownPct}%
          </SimulationMetric>
          <SimulationMetric
            label={tooFast ? "Words/min · fast" : "Words/min"}
            valueClassName={wpmClass(sim.wordsPerMinute, wpm)}
          >
            {hasPace(sim) ? Math.round(sim.wordsPerMinute) : "Unavailable"}
          </SimulationMetric>
        </span>
        <span className="simulation-chevron text-xl text-muted" aria-hidden>
          {open ? "▾" : "›"}
        </span>
      </button>

      {!!targets?.topWords.length && (
        <p className="px-4 pb-3 text-sm text-muted">
          Words this show could teach you:{" "}
          <span className="text-text">
            {targets.topWords.map((word, i) => (
              <span key={word.lemma} className="inline-block whitespace-nowrap">
                {i > 0 ? " · " : ""}
                {word.lemma}
              </span>
            ))}
          </span>
        </p>
      )}
      {open && (
        <ReadingDialog
          page
          title="Forecast details"
          heading=""
          onClose={() => setOpen(false)}
        >
          <div className="forecast-body">
            <section>
              <div data-coast-art="" className="plan-cover forecast-title">
                {sim.posterUrl && sim.posterUrl !== failedPoster ? (
                  <img
                    src={sim.posterUrl}
                    alt=""
                    onError={() => setFailedPoster(sim.posterUrl)}
                  />
                ) : (
                  <Glyph name="Harbor" />
                )}
                <h3 lang={sim.lang}>{sim.title}</h3>
                <p>
                  {sim.seasonNumber !== null
                    ? "Season " +
                      sim.seasonNumber +
                      " · " +
                      sim.episodeCount +
                      (sim.episodeCount === 1 ? " episode" : " episodes")
                    : "Movie"}
                  {" · "}
                  {sim.totalRuntimeMinutes} min
                </p>
              </div>
              <div className="forecast-gain">
                <small>Expected gain</small>
                <strong>
                  {sim.gainedCount} {sim.gainedCount === 1 ? "word" : "words"}
                </strong>
                <span>{sim.gainPerHour.toFixed(1)} / viewing hour</span>
                <progress
                  aria-label="Natural comprehension"
                  value={sim.knownRatio}
                  max={1}
                />
                <div>
                  Natural comprehension <b>{knownPct}%</b>
                </div>
              </div>
              <div className="forecast-facts">
                {Object.entries({
                  "New words met": sim.seededCount,
                  "Speaking speed": hasPace(sim)
                    ? Math.round(sim.wordsPerMinute) + " wpm"
                    : "Unavailable",
                  Watching: sim.viewMinutesPerDay + " min/day",
                  "Reviews per day": sim.reviewsPerDay,
                  "Study aids": sim.watchGlossed ? "Glossed" : "Off",
                  "Estimated duration": sim.simDays + " days",
                }).map(([k, v]) => (
                  <p key={k}>
                    {k}
                    <strong>{v}</strong>
                  </p>
                ))}
              </div>
            </section>
            <div className="flex flex-col gap-4">
              {sim.genres.length > 0 && (
                <p className="text-sm text-muted">{sim.genres.join(" · ")}</p>
              )}
              {detailError !== null && (
                <div className="grid justify-items-start gap-2">
                  <FaultNotice fault={detailError} />
                  <button
                    className="min-h-12 px-2 font-medium text-accent"
                    onClick={() => retry((n) => n + 1)}
                  >
                    Retry details
                  </button>
                </div>
              )}
              {detail === null && detailError === null && (
                <p className="text-sm text-muted">
                  <LoadingLabel>Loading details…</LoadingLabel>
                </p>
              )}
              {detail !== null && (
                <SimulationDetails detail={detail} wpm={wpm} />
              )}
              {!!targets?.episodes.length && (
                <section
                  aria-label="Season target words"
                  className="rounded-card border border-border p-3"
                >
                  <label className="flex flex-wrap items-center gap-3 text-sm">
                    Words to prepare for
                    <select
                      className={
                        "min-h-11 rounded border border-border bg-surface px-2"
                      }
                      value={targetEpisode ?? targets.episodes[0].episode}
                      onChange={(event) =>
                        setTargetEpisode(Number(event.target.value))
                      }
                    >
                      {targets.episodes.map((row) => (
                        <option key={row.episode} value={row.episode}>
                          Episode {row.episode}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-1 text-xs text-muted">
                    Based on prepared public subtitles. Words in later episodes
                    count less.
                  </p>
                  <ul className="mt-3 flex flex-col gap-2 text-sm">
                    {(
                      targets.episodes.find(
                        (row) => row.episode === targetEpisode,
                      ) ?? targets.episodes[0]
                    ).targets.map((word) => (
                      <li key={word.lemma}>
                        <strong>{word.lemma}</strong>
                        {word.reading && word.reading !== word.lemma
                          ? ` (${word.reading})`
                          : ""}{" "}
                        <span className="text-muted">
                          · {word.count}× ·{" "}
                          {word.episodesAway === 0
                            ? "this episode"
                            : `in ${word.episodesAway} ` +
                              `episode${word.episodesAway === 1 ? "" : "s"}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div className="forecast-commands">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onRerun(sim);
                  }}
                  className={
                    "rounded-[10px] border border-border px-3 py-1.5 text-sm " +
                    "text-text transition-colors hover:border-accent " +
                    "hover:text-accent"
                  }
                >
                  <Icon name="refresh" size={18} /> Rerun with current data
                </button>
                <DeleteSimulationButton
                  title={sim.title}
                  subtitle={
                    sim.seasonNumber === null
                      ? "Movie"
                      : "Season " + sim.seasonNumber
                  }
                  poster={sim.posterUrl === failedPoster ? null : sim.posterUrl}
                  id={sim.id}
                  onDeleted={onDeleted}
                />
              </div>
            </div>
          </div>
        </ReadingDialog>
      )}
    </li>
  );
}

function SimulationMetric({
  label,
  valueClassName,
  children,
}: {
  label: string;
  valueClassName: string;
  children: ReactNode;
}) {
  return (
    <span>
      <strong className={valueClassName}>{children}</strong>
      <span>{label}</span>
    </span>
  );
}
