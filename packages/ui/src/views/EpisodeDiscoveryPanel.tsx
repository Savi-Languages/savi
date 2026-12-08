import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import {
  discoverEpisode,
  discoveryStatus,
  type DiscoveryReport,
  type DiscoveryStatus,
} from "../lib/episodeDiscovery";
import {
  discoveryRecordings,
  type DiscoveryChoice,
  type DiscoveryPage,
} from "../lib/discoveryRecordings";
import type { WatchReviewItem } from "../lib/watchReview";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";

const JMDICT_PROJECT_URL =
  "https://www.edrdg.org/wiki/JMdict-EDICT_Dictionary_Project.html";

export default function EpisodeDiscoveryPanel({
  items,
  onAdded,
  onEnabledChange,
  expanded = true,
  loadPage = discoveryRecordings,
}: {
  items: WatchReviewItem[];
  onAdded: () => void;
  onEnabledChange?: (enabled: boolean) => void;
  expanded?: boolean;
  loadPage?: typeof discoveryRecordings;
}) {
  const [browsing, setBrowsing] = useState(expanded);
  const [recordings, setRecordings] = useState<DiscoveryPage>({ choices: [] });
  const [loadingRecordings, setLoadingRecordings] = useState(false);
  const [recordingRetry, setRecordingRetry] = useState(0);
  const request = useRef(0);
  const [status, setStatus] = useState<DiscoveryStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<DiscoveryReport | null>(null);
  const alive = useRef(true);
  const running = useRef(false);
  const autoAttempted = useRef(false);
  const statusRequest = useRef(0);
  useEffect(() => {
    if (expanded) setBrowsing(true);
  }, [expanded]);
  const needsRecordings = !!status?.enabled && (browsing || !!status.remaining);
  useEffect(() => {
    const version = ++request.current;
    if (!needsRecordings) {
      setRecordings({ choices: [] });
      setLoadingRecordings(false);
      return;
    }
    setLoadingRecordings(true);
    loadPage(browsing ? 12 : 1)
      .then((page) => {
        if (version === request.current) setRecordings(page);
      })
      .catch(() => {
        if (version === request.current)
          setRecordings({
            choices: [],
            warning: "Recordings could not be loaded.",
          });
      })
      .finally(() => {
        if (version === request.current) setLoadingRecordings(false);
      });
    return () => {
      request.current++;
    };
  }, [needsRecordings, browsing, loadPage, recordingRetry]);

  async function loadMore(retrying = false) {
    const cursor = retrying ? recordings.retry : recordings.next;
    if (!cursor || loadingRecordings) return;
    const version = request.current;
    setLoadingRecordings(true);
    try {
      const page = await loadPage(12, cursor);
      if (version !== request.current) return;
      setRecordings((old) => {
        const seen = new Set(old.choices.map((choice) => choice.key));
        const next = { ...(retrying ? old.next : {}), ...page.next };
        const retry = { ...(retrying ? {} : old.retry), ...page.retry };
        return {
          next: Object.keys(next).length ? next : undefined,
          retry: Object.keys(retry).length ? retry : undefined,
          warning:
            page.warning || (!retrying && old.retry ? old.warning : undefined),
          choices: [
            ...old.choices,
            ...page.choices.filter((choice) => !seen.has(choice.key)),
          ],
        };
      });
    } catch {
      if (version === request.current)
        setRecordings((old) => ({
          ...old,
          next: retrying ? old.next : undefined,
          retry: { ...old.retry, ...cursor },
          warning: "More recordings could not be loaded.",
        }));
    } finally {
      if (version === request.current) setLoadingRecordings(false);
    }
  }
  const choices = recordings.choices;
  const episode = choices.find((e) => e.key === selected) ?? choices[0];
  const refresh = useCallback(async () => {
    const id = ++statusRequest.current;
    setStatusError(false);
    try {
      const s = await discoveryStatus();
      if (alive.current && id === statusRequest.current) {
        setStatus(s);
        onEnabledChange?.(s.enabled);
      }
    } catch {
      if (alive.current && id === statusRequest.current) {
        setStatus(null);
        setStatusError(true);
      }
    }
  }, [onEnabledChange]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);
  const resetAt = status?.resetsAtMs;
  useEffect(() => {
    if (!resetAt) return;
    let checking = false;
    const checkReset = async () => {
      if (checking || document.hidden || Date.now() < resetAt) return;
      checking = true;
      try {
        await refresh();
      } finally {
        checking = false;
      }
    };
    const delay = resetAt - Date.now();
    const timer = window.setTimeout(checkReset, delay > 0 ? delay : 60_000);
    document.addEventListener("visibilitychange", checkReset);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkReset);
    };
  }, [resetAt, refresh]);
  async function scan(choice: DiscoveryChoice | undefined = episode) {
    if (!choice || !status?.enabled || !status.remaining || running.current)
      return;
    running.current = true;
    setBusy(true);
    setError("");
    setReport(null);
    try {
      const check = guardAccount(api);
      const recording = await choice.open();
      check();
      if (!alive.current) return;
      const r = await discoverEpisode(recording, items);
      check();
      if (alive.current) {
        setReport(r);
        if (r.added) onAdded();
        await refresh();
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  // Opening Review with the option enabled scans the latest recording once.
  // Browsing or selecting another recording requires a manual scan.
  useEffect(() => {
    if (saving || !status) return;
    if (!status.enabled) {
      autoAttempted.current = false;
      return;
    }
    // A new allowance while this screen stays open enables manual scanning.
    // It must not start another chargeable task unprompted.
    if (!status.remaining) autoAttempted.current = true;
    if (!autoAttempted.current && episode && !running.current) {
      autoAttempted.current = true;
      void scan(choices[0]);
    }
  }, [saving, status?.enabled, status?.remaining, choices]);
  return (
    <section
      aria-label="Extra discoveries"
      className="rounded-2xl border border-border bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Words you may have missed</h2>
        <span className="text-sm text-muted">
          {status ? (
            `${status.used} / ${status.limit} today`
          ) : statusError ? (
            <button className="linklike" onClick={() => void refresh()}>
              Retry allowance check
            </button>
          ) : (
            <LoadingLabel>Checking allowance…</LoadingLabel>
          )}
        </span>
      </div>
      <p className="mt-2 text-sm text-muted">
        Up to 10 extra AI picks from your episode, beyond your hover choices.
        Fewer when there aren’t enough useful gaps.
      </p>
      <label className="mt-3 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={status?.enabled ?? false}
          disabled={busy || saving || !status}
          onChange={async (e) => {
            const value = e.target.checked;
            const previous = status;
            setSaving(true);
            setStatus((s) => (s ? { ...s, enabled: value } : s));
            setError("");
            try {
              await api.putSetting("saviEpisodeDiscoveries", value, Date.now());
              await refresh();
            } catch (cause) {
              setStatus(previous);
              setError(String(cause));
            } finally {
              setSaving(false);
            }
          }}
        />
        <span>
          Find extra words when I open episode review
          <span className="mt-1 block text-xs text-muted">
            Sends the full saved subtitles and relevant Anki/Savi evidence to
            your configured AI. Only recorded scenes can become review cards.
          </span>
        </span>
      </label>
      {status?.enabled && (
        <div className="mt-4 space-y-3">
          {choices.length ? (
            <label className="block text-sm">
              Episode
              <select
                aria-label="Episode for extra discoveries"
                disabled={busy}
                value={episode?.key ?? ""}
                onChange={(e) => setSelected(e.target.value)}
                className={
                  "mt-2 block min-h-11 w-full min-w-0 rounded-lg border " +
                  "border-border bg-surface-2 p-2 text-base"
                }
              >
                {choices.map((e) => (
                  <option key={e.key} value={e.key}>
                    {e.show ? e.show + " · " : ""}
                    {e.title}
                  </option>
                ))}
              </select>
            </label>
          ) : loadingRecordings ? (
            <p role="status">
              <LoadingLabel>Loading recordings…</LoadingLabel>
            </p>
          ) : needsRecordings && !recordings.warning ? (
            <p className="text-sm text-muted">
              A recorded episode with its full subtitles is needed. It will
              appear here after syncing.
            </p>
          ) : null}
          {recordings.next && (
            <button
              className="linklike"
              disabled={loadingRecordings || busy}
              onClick={() => void loadMore()}
            >
              {loadingRecordings ? (
                <LoadingLabel>Loading recordings…</LoadingLabel>
              ) : (
                "More recordings"
              )}
            </button>
          )}
          {recordings.warning && (
            <p role="status">
              {recordings.warning}{" "}
              <button
                className="linklike"
                disabled={loadingRecordings || busy}
                onClick={() => {
                  if (recordings.retry) void loadMore(true);
                  else setRecordingRetry((n) => n + 1);
                }}
              >
                Retry recordings
              </button>
            </p>
          )}
          {busy ? (
            <ReviewLoadingIndicator
              label={
                "AI is comparing the episode with your knowledge and hover " +
                "choices…"
              }
            />
          ) : (
            <button
              type="button"
              disabled={saving || !episode || status.remaining === 0}
              onClick={() => void scan()}
              className={
                "min-h-11 rounded-xl bg-accent px-4 py-3 font-medium " +
                "text-accent-ink disabled:opacity-50"
              }
            >
              {status.remaining === 0
                ? "Today’s 10 discoveries are saved"
                : error
                  ? "Retry episode analysis"
                  : "Find useful words I missed"}
            </button>
          )}
          <p className="text-xs text-muted">
            Separate from your 20 hover picks. Daily allowances reset at 00:00
            UTC; due reviews don’t use a new-item slot.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      )}
      {report && (
        <div role="status" className="mt-3 text-sm">
          <p className="font-medium">
            {report.added} extra {report.added === 1 ? "item" : "items"} saved
          </p>
          <p className="mt-1 text-muted">{report.summary}</p>
          {!!report.picks?.length && (
            <details className="mt-3">
              <summary className="min-h-11 cursor-pointer py-3 text-accent">
                See ranked picks and frequency evidence
              </summary>
              <ol className="mt-3 space-y-4">
                {report.picks.map((p) => (
                  <li key={p.id}>
                    <strong>
                      {p.rank}. {p.focus}
                    </strong>
                    <p>{p.reason}</p>
                    {p.frequency.map((f) => (
                      <p key={f.lemma} className="mt-1 text-xs text-muted">
                        {f.lemma}: {f.episodeCount} occurrences in this episode
                        · {f.priorExposureDays} prior exposure days
                        {f.dictionary.common ? " · JMdict commonness tag" : ""}
                        {f.dictionary.newspaperRankBand
                          ? ` · Newspaper rank band ` +
                            `${f.dictionary.newspaperRankBand.join("–")}`
                          : ""}
                        .{" "}
                        <a
                          className="text-accent"
                          href={JMDICT_PROJECT_URL}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Frequency source
                        </a>
                      </p>
                    ))}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
