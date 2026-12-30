import LoadingLabel from "../LoadingLabel";
import PreferenceSwitch from "../PreferenceSwitch";
import { Fragment, type ReactNode } from "react";
import { navigate } from "../../lib/navigation";
import Icon from "../Icon";
import type { SaviError } from "../../lib/saviError";
import FaultNotice from "../FaultNotice";
import type { MediaSetup } from "./session";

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

export function SetupStep(props: {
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
            <PreferenceSwitch
              className="simulation-gloss"
              role="checkbox"
              checked={props.watchGlossed}
              onChange={props.setWatchGlossed}
            >
              <span>
                Watch with glossing
                <small>Restudy unfamiliar words as they appear.</small>
              </span>
            </PreferenceSwitch>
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
