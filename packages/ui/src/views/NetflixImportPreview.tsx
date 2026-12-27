import Icon from "./Icon";
import "../coast/viewing.css";
import { useMemo, useState } from "react";
import NetflixAiReview, { type NetflixAiReviewProps } from "./NetflixAiReview";
import {
  groupNetflixRows,
  viewingRecords,
  type NetflixPreviewRow,
} from "../lib/netflixPreview";
import type { ImportStatus } from "../lib/netflixImport";

const labels: Record<ImportStatus, string> = {
  ready: "Ready",
  queued: "Queued for sync",
  "future-date": "Future viewing date",
  "needs-match": "Needs a match",
  "needs-runtime": "Needs runtime",
  "already-imported": "Already imported",
  "already-captured": "Already captured",
  "needs-capture-match": "Possible captured watch",
};
interface Props {
  rows: NetflixPreviewRow[];
  eligible?: number;
  source?: string;
  onImport?: () => void;
  busy: boolean;
  onSuggest?: NetflixAiReviewProps["onSuggest"];
  onApplySuggestions?: NetflixAiReviewProps["onApply"];
  onMatch: (index: number) => void;
  onRuntime: (index: number, minutes: number) => void;
  onRuntimeBatch: (indices: number[], minutes: number) => void;
  onSkip: (index: number, skip: boolean) => void;
  onOverrideCapture: (index: number, override: boolean) => void;
}
export default function NetflixImportPreview({
  rows,
  eligible,
  source,
  onImport,
  busy,
  onMatch,
  onRuntime,
  onRuntimeBatch,
  onSkip,
  onOverrideCapture,
  onSuggest,
  onApplySuggestions,
}: Props) {
  const groups = useMemo(() => groupNetflixRows(rows), [rows]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [estimates, setEstimates] = useState<Record<string, string>>({});
  const visible = groups.filter(
    (g) =>
      (!reviewOnly || g.needsReview > 0) &&
      g.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase().trim()),
  );
  const ready = eligible ?? groups.reduce((n, g) => n + g.ready, 0);
  const counted = groups.reduce((n, g) => n + g.imported, 0);
  const review = groups.reduce((n, g) => n + g.needsReview, 0);
  const input =
    "min-h-11 min-w-0 max-w-full rounded-[10px] border border-border " +
    "bg-surface-2 px-3 text-base text-text";
  return (
    <div className="history-check">
      <div className="history-count">
        <strong>{viewingRecords(rows.length)}</strong>
        <span>{review} to review</span>
        {source && <small>{source}</small>}
        <progress
          max={Math.max(1, rows.length)}
          value={ready}
          aria-label="Ready to import"
        />
        <small>
          {ready} ready · {counted} already imported
        </small>
        {onImport && (
          <button
            type="button"
            disabled={busy || !ready}
            className="coast-sheet-done"
            onClick={onImport}
          >
            <Icon name="download" size={18} />
            Import {viewingRecords(ready)}
          </button>
        )}
      </div>
      <div className="history-filter">
        <input
          aria-label="Find a show or film"
          placeholder="Find a show or film"
          className={input}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <label>
          Needs review only
          <input
            type="checkbox"
            checked={reviewOnly}
            onChange={(e) => setReviewOnly(e.target.checked)}
          />
        </label>
      </div>
      {visible.length === 0 && (
        <p className="text-sm text-muted">No shows match this filter.</p>
      )}
      {visible.map((group) => {
        const open = expanded.has(group.key);
        const missingRuntime = group.entries
          .filter(
            (e) =>
              e.value.status === "needs-runtime" &&
              e.value.identity &&
              !e.value.skip,
          )
          .map((e) => e.index);
        const estimate = Number(estimates[group.key]);
        return (
          <div
            key={group.key}
            className="overflow-hidden rounded-[10px] border border-border"
          >
            <button
              type="button"
              aria-expanded={open}
              className={
                "flex min-h-14 w-full items-center gap-3 bg-surface-2 p-3 " +
                "text-left"
              }
              onClick={() =>
                setExpanded((old) => {
                  const next = new Set(old);
                  if (open) next.delete(group.key);
                  else next.add(group.key);
                  return next;
                })
              }
            >
              <span aria-hidden="true" className="text-muted">
                {open ? "▾" : "▸"}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{group.title}</span>
                <span className="block text-xs text-muted">
                  {viewingRecords(group.entries.length)}
                  {group.mediaType === "movie" ? " · Film" : ""}
                </span>
              </span>
              <span
                className={"flex flex-wrap justify-end gap-x-3 gap-y-1 text-xs"}
              >
                {group.needsReview > 0 && (
                  <span className="text-accent">
                    {group.needsReview} to review
                  </span>
                )}
                {group.ready > 0 && <span>{group.ready} ready</span>}
                {group.imported > 0 && (
                  <span className="text-muted">{group.imported} imported</span>
                )}
                {group.queued > 0 && (
                  <span className="text-muted">{group.queued} queued</span>
                )}
                {group.skipped > 0 && (
                  <span className="text-muted">{group.skipped} skipped</span>
                )}
              </span>
            </button>
            {open &&
              onSuggest &&
              onApplySuggestions &&
              group.entries.some(
                (e) => !e.value.skip && e.value.status === "needs-match",
              ) && (
                <NetflixAiReview
                  key={JSON.stringify(
                    group.entries.map((e) => [
                      e.index,
                      e.value.status,
                      e.value.skip,
                      e.value.identity,
                    ]),
                  )}
                  group={group}
                  busy={busy}
                  onSuggest={onSuggest}
                  onApply={onApplySuggestions}
                />
              )}
            {open && missingRuntime.length > 1 && (
              <div
                className={
                  "flex flex-col gap-2 border-t border-border p-3 text-sm"
                }
              >
                <p className="text-muted">
                  Use one estimate for the missing runtimes if these episodes
                  are approximately the same length. Existing runtimes are kept.
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1">
                    Estimate per episode (minutes)
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      disabled={busy}
                      className={`${input} w-32`}
                      value={estimates[group.key] ?? ""}
                      onChange={(e) =>
                        setEstimates((prev) => ({
                          ...prev,
                          [group.key]: e.target.value,
                        }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className={`${input} text-accent disabled:opacity-50`}
                    disabled={
                      busy ||
                      !Number.isFinite(estimate) ||
                      estimate < 1 ||
                      estimate > 1440
                    }
                    onClick={() => onRuntimeBatch(missingRuntime, estimate)}
                  >
                    Apply estimate to {missingRuntime.length} episodes
                  </button>
                </div>
              </div>
            )}
            {open && (
              <div className="overflow-auto sm:max-h-96">
                <table className="w-full text-left text-sm">
                  <thead className="hidden sm:table-header-group">
                    <tr>
                      <th className="p-3">Episode / viewing record</th>
                      <th className="p-3">Match / estimate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.entries.map(({ value: r, index }) => (
                      <tr
                        key={index}
                        className={
                          "flex flex-col border-t border-border sm:table-row"
                        }
                      >
                        <td className="block p-3 align-top sm:table-cell">
                          <div>{r.row.title}</div>
                          <div className="text-xs text-muted">
                            {r.row.date}
                            {r.row.ordinal
                              ? ` · repeat ${r.row.ordinal + 1}`
                              : ""}
                          </div>
                        </td>
                        <td className="block p-3 align-top sm:table-cell">
                          <div>{labels[r.status]}</div>
                          {r.identity && (
                            <div className="text-xs text-muted">
                              {r.identity.title}
                              {r.identity.mediaType === "tv"
                                ? ` S${r.identity.season}E${r.identity.episode}`
                                : ""}{" "}
                              · {r.identity.runtimeMinutes ?? "?"} min
                            </div>
                          )}
                          {![
                            "already-captured",
                            "already-imported",
                            "queued",
                            "future-date",
                          ].includes(r.status) && (
                            <button
                              type="button"
                              disabled={busy}
                              className="min-h-11 text-accent"
                              onClick={() => onMatch(index)}
                            >
                              Change match
                            </button>
                          )}
                          {r.status === "needs-runtime" && r.identity && (
                            <label className="flex flex-col gap-1">
                              Runtime in minutes
                              <input
                                type="number"
                                min={1}
                                max={1440}
                                disabled={busy}
                                className={`${input} w-28`}
                                onBlur={(e) => {
                                  const minutes = Number(e.target.value);
                                  if (minutes >= 1 && minutes <= 1440)
                                    onRuntime(index, minutes);
                                }}
                              />
                            </label>
                          )}
                          {["needs-capture-match", "already-captured"].includes(
                            r.status,
                          ) && (
                            <label
                              className={
                                "flex min-h-11 items-center gap-2 text-xs " +
                                "text-muted"
                              }
                            >
                              <input
                                type="checkbox"
                                disabled={busy}
                                checked={!!r.overrideCapture}
                                onChange={(e) =>
                                  onOverrideCapture(index, e.target.checked)
                                }
                              />
                              I checked my captured watches on this date and
                              this is a different watch.
                            </label>
                          )}
                          {![
                            "already-captured",
                            "already-imported",
                            "queued",
                          ].includes(r.status) && (
                            <label
                              className={
                                "flex min-h-11 items-center gap-2 text-xs " +
                                "text-muted"
                              }
                            >
                              <input
                                type="checkbox"
                                disabled={busy}
                                checked={!!r.skip}
                                onChange={(e) =>
                                  onSkip(index, e.target.checked)
                                }
                              />
                              Skip this record
                            </label>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
