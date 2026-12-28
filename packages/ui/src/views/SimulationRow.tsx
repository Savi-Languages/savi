import ReadingDialog from "./ReadingDialog";
import { Glyph } from "../coast/studio/Glyph";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useState } from "react";
import { trackAnalyticsEvent } from "../lib/analytics";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import { densifyBands } from "../lib/rankHistogram";
import { hasPace, formatRuntime, type WpmThreshold } from "../lib/showSim";
import { generatedTile } from "../lib/showTile";
import type { ShowSimulationDetail, ShowSimulationSummary } from "../lib/types";
import type { SeasonTargets } from "../lib/targets";
import RankHistogram from "./RankHistogram";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";
import "./simulationRow.css";

interface Props {
  sim: ShowSimulationSummary;
  wpm: WpmThreshold;
  onDeleted(id: string): void;
  /** Re-open the setup flow prefilled for this show+season. */
  onRerun(sim: ShowSimulationSummary): void;
}

const KNOWN_RED_BELOW = 0.7;

export function knownPctClass(knownRatio: number): string {
  return knownRatio < KNOWN_RED_BELOW ? "text-danger" : "text-text";
}

/** The season/film chip text (SV-48): `"S<n>"` for a TV season, `"Film"`
 *  when there is no season — a movie simulation has `seasonNumber: null`,
 *  and rendering that unconditionally as `S${sim.seasonNumber}` produced a
 *  bare "Snull" chip. */
export function seasonLabel(seasonNumber: number | null): string {
  return seasonNumber !== null ? `S${seasonNumber}` : "Film";
}

function wpmClass(wordsPerMinute: number, wpm: WpmThreshold): string {
  return wordsPerMinute > wpm.thresholdWpm ? "text-danger" : "text-text";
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
          <span>
            <strong className="text-accent">
              {sim.gainPerHour.toFixed(1)}
            </strong>
            <span>Words gained/h</span>
          </span>
          <span>
            <strong className={knownPctClass(sim.knownRatio)}>
              {knownPct}%
            </strong>
            <span>Words known</span>
          </span>
          <span>
            <strong className={wpmClass(sim.wordsPerMinute, wpm)}>
              {hasPace(sim) ? Math.round(sim.wordsPerMinute) : "Unavailable"}
            </strong>
            <span>{tooFast ? "Words/min · fast" : "Words/min"}</span>
          </span>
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
              {detail !== null && <Expanded detail={detail} wpm={wpm} />}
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

function Expanded({
  detail,
  wpm,
}: {
  detail: ShowSimulationDetail;
  wpm: WpmThreshold;
}) {
  const ran = new Date(detail.createdAtMs);
  const gloss = detail.watchGlossed ? "glossed" : "unglossed";
  return (
    <>
      {detail.distributionAvailable ? (
        <GainDistribution detail={detail} />
      ) : (
        <p className="text-sm text-muted">
          Word-frequency distribution isn't available for this language yet.
        </p>
      )}
      <details className="forecast-method">
        <summary>How this forecast was calculated</summary>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-muted">Expected gain</dt>
            <dd className="text-text">
              {detail.gainedCount} words learned (
              {detail.gainPerHour.toFixed(1)}
              /h runtime)
              <span className="block text-xs text-muted">
                matured within ~2 months of watching, beyond what reviews alone
                would teach
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-muted">New words met</dt>
            <dd className="text-text">
              {detail.seededCount} enter your review queue
            </dd>
          </div>
          <div>
            <dt className="text-muted">Natural comprehension</dt>
            <dd className={knownPctClass(detail.knownRatio)}>
              {Math.round(detail.knownRatio * 100)}% of word tokens
            </dd>
          </div>
          <div>
            <dt className="text-muted">Speaking speed</dt>
            <dd className={wpmClass2(detail.wordsPerMinute, wpm)}>
              {hasPace(detail)
                ? Math.round(detail.wordsPerMinute) + " wpm"
                : "Unavailable"}
              <span className="block text-xs text-muted">
                red above {Math.round(wpm.thresholdWpm)} wpm —{" "}
                {wpm.basis === "measured"
                  ? "120% of your measured listening speed"
                  : wpm.basis === "simulated"
                    ? "120% of your watched average"
                    : "default threshold"}
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-muted">Simulated plan</dt>
            <dd className="text-text">
              {Math.round(detail.viewMinutesPerDay)} min/day,{" "}
              {Math.round(detail.reviewsPerDay)} reviews/day, {gloss} —{" "}
              {detail.simDays} days
            </dd>
          </div>
          <div>
            <dt className="text-muted">Simulated on</dt>
            <dd className="text-text">{ran.toLocaleDateString()}</dd>
          </div>
        </dl>
      </details>
    </>
  );
}

function wpmClass2(wordsPerMinute: number, wpm: WpmThreshold): string {
  return wordsPerMinute > wpm.thresholdWpm ? "text-danger" : "text-text";
}

/** Where on the frequency curve the predicted gains fall — the same rank
 *  histogram the words tab uses for coverage, so the two read alike.
 *
 *  Two shape differences from the payload are handled here rather than in the
 *  chart: the cloud omits bands with no gains (a histogram's bins must tile
 *  the axis, so `densifyBands` restores the zeros), and off-list words have no
 *  rank at all, so they cannot sit on a rank axis — they get the same
 *  below-the-chart line the coverage view gives them. */
function GainDistribution({ detail }: { detail: ShowSimulationDetail }) {
  const bins = useMemo(
    () =>
      densifyBands(detail.gainBands).map((b) => ({
        startRank: b.startRank,
        endRank: b.endRank,
        label: b.label,
        values: { gained: b.count },
      })),
    [detail.gainBands],
  );

  if (bins.length === 0 && detail.gainOffList === 0) {
    return (
      <p className="text-sm text-muted">
        No predicted word gains to break down.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {bins.length > 0 && (
        <div className="forecast-plot">
          <RankHistogram
            bins={bins}
            series={GAIN_SERIES}
            yLabel="Words gained"
            heading="Gains by frequency"
            heightClass="h-44"
          />
        </div>
      )}
      {detail.gainOffList > 0 && (
        <p className="text-xs text-muted">
          Plus {detail.gainOffList} gained word
          {detail.gainOffList === 1 ? "" : "s"} outside this ranked list.
        </p>
      )}
      {detail.gainSupersenses.length > 0 && (
        <p className="flex flex-wrap gap-1.5 text-xs text-muted">
          {detail.gainSupersenses.slice(0, 8).map((s) => (
            <span
              key={s.domain}
              className="rounded-full border border-border px-2 py-0.5"
            >
              {s.label} × {s.count}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** Single series — these are all the same kind of word (predicted to reach
 *  Known), so the colour is the words tab's "known" green rather than the
 *  generic accent. */
const GAIN_SERIES = [
  { key: "gained", color: "var(--color-word-known)", label: "Words gained" },
];

function DeleteSimulationButton({
  subtitle,
  poster,
  id,
  title,
  onDeleted,
}: {
  id: string;
  title: string;
  subtitle: string;
  poster?: string | null;
  onDeleted(id: string): void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  const dismiss = () => {
    if (!busy) {
      setArmed(false);
      setError(null);
    }
  };
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteSimulation(id);
      trackAnalyticsEvent({ event: "show_simulation_deleted" });
      onDeleted(id);
    } catch (e) {
      setBusy(false);
      setError(
        toSaviError(e, {
          component: "ui.simulationRow",
          code: "delete_failed",
        }),
      );
    }
  }
  return (
    <>
      <button className="forecast-remove" onClick={() => setArmed(true)}>
        <Icon name="trash" size={18} /> Remove forecast
      </button>
      {armed && (
        <ReadingDialog
          title="Remove forecast?"
          onClose={dismiss}
          footer={
            <div className="forecast-actions">
              <button disabled={busy} onClick={dismiss}>
                Keep
              </button>
              <button
                disabled={busy}
                className="remove-confirm"
                onClick={() => void remove()}
              >
                <Icon name="trash" size={18} />
                {busy ? "Removing…" : "Remove"}
              </button>
            </div>
          }
        >
          <div className="source-heading" data-coast-art="">
            {poster ? <img alt="" src={poster} /> : <Glyph name="Harbor" />}
            <span>
              <strong>{title}</strong>
              <small>{subtitle}</small>
            </span>
          </div>
          <p className="forecast-warning">
            This removes the estimate from Forecasts. Your recordings, progress
            and vocabulary stay in Soak.
          </p>
          {error && <FaultNotice fault={error} />}
        </ReadingDialog>
      )}
    </>
  );
}
