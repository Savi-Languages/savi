import Icon from "./Icon";
import "../coast/recording-words.css";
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
  onDecisions,
  onEnabledChange,
  expanded = true,
  loadPage = discoveryRecordings,
}: {
  items: WatchReviewItem[];
  onAdded: () => void;
  onDecisions?: () => void;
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
  const needsRecordings =
    !!status &&
    (!!onDecisions || (status.enabled && (browsing || !!status.remaining)));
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
    if (saving || !status || onDecisions) return;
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
  }, [saving, status?.enabled, status?.remaining, choices, onDecisions]);
  return (
    <section
      aria-label="Extra discoveries"
      className="discovery-page recording-words"
    >
      <div className="discovery-limit">
        <div>
          <h2 className="font-semibold">Daily allowance</h2>
          <span className="text-sm text-muted">
            {status ? (
              <>
                <span className="sr-only">
                  {status.used} / {status.limit} today
                </span>
                {status.remaining} left
              </>
            ) : statusError ? (
              <button className="linklike" onClick={() => void refresh()}>
                Retry allowance check
              </button>
            ) : (
              <LoadingLabel>Checking allowance…</LoadingLabel>
            )}
          </span>
        </div>
        {status && (
          <progress
            value={status.used}
            max={status.limit}
            aria-label="Daily discoveries used"
          />
        )}
        <p>
          Up to {status?.limit ?? 10} additional picks per day, separate from
          hover picks. Resets at 00:00 UTC.
        </p>
      </div>
      <label className="discovery-toggle">
        <input
          type="checkbox"
          aria-label="Find extra words when I open episode review"
          aria-describedby="discovery-privacy"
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
        <span>Find extra words on open</span>
      </label>
      {status && (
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
          <p id="discovery-privacy">
            <Icon name="privacy" size={18} />
            <span>
              Analysis sends full saved subtitles and relevant vocabulary
              evidence to your configured AI provider. Only recorded scenes
              become cards.
            </span>
          </p>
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
              disabled={
                !status.enabled || saving || !episode || status.remaining === 0
              }
              onClick={() => void scan()}
              aria-label={
                status.remaining && !error
                  ? "Find useful words I missed"
                  : undefined
              }
              className="coast-sheet-done"
            >
              <Icon name="find-word" size={18} />
              {status.remaining === 0
                ? "Today’s 10 discoveries are saved"
                : error
                  ? "Retry episode analysis"
                  : "Find words I missed"}
            </button>
          )}
          {onDecisions && (
            <button className="coast-sheet-row" onClick={onDecisions}>
              <Icon name="clock" size={20} />
              <span>All decisions</span>
            </button>
          )}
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
