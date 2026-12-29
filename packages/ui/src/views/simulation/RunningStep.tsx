import { SheetAction } from "../SheetAction";
import LoadingLabel from "../LoadingLabel";
import { useRef, useState } from "react";
import {
  cachedUploadEpisodes,
  doneCount,
  type RunState,
} from "../../lib/addSimFlow";
import { navigate } from "../../lib/navigation";
import { etaMs } from "../../lib/showSim";
import Icon from "../Icon";
import type { SaviError } from "../../lib/saviError";
import FaultNotice from "../FaultNotice";
import ReadingDialog from "../ReadingDialog";
import { faultHeadline } from "../faultPresentation";
import { ACCEPT_SUBTITLES } from "./SearchStep";
import { doneSummary } from "./session";

export function RunningStep({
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
        <SheetAction
          icon="warning"
          detail={`${missing.length} missing`}
          onClick={() => inspect(true)}
        >
          Incomplete plan
        </SheetAction>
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
                <SheetAction
                  icon={failed ? "refresh" : "captions"}
                  detail={failed ? "Retry subtitle search" : "Upload subtitles"}
                  onClick={() => {
                    if (failed) {
                      inspect(false);
                      onRetry(n);
                    } else {
                      uploads.current.get(n)?.click();
                    }
                  }}
                >
                  {name}
                </SheetAction>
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
          <SheetAction
            icon="clock"
            onClick={() => {
              inspect(false);
              edit(minutes.map(String));
            }}
          >
            Edit runtimes
          </SheetAction>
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
