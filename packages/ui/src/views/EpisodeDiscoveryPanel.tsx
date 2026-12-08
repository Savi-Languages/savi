import LoadingLabel from "./LoadingLabel";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import {
  discoverEpisode,
  discoveryStatus,
  type DiscoveryReport,
  type DiscoveryStatus,
} from "../lib/episodeDiscovery";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { WatchReviewItem } from "../lib/watchReview";
import ReviewLoadingIndicator from "./ReviewLoadingIndicator";

const JMDICT_PROJECT_URL =
  "https://www.edrdg.org/wiki/JMdict-EDICT_Dictionary_Project.html";

export default function EpisodeDiscoveryPanel({
  episodes,
  items,
  onAdded,
  loadRecordings,
}: {
  episodes: LibraryEpisode[];
  items: WatchReviewItem[];
  onAdded: () => void;
  loadRecordings?: () => void;
}) {
  const [status, setStatus] = useState<DiscoveryStatus | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<DiscoveryReport | null>(null);
  const alive = useRef(true);
  const running = useRef(false);
  const attempted = useRef(new Map<string, number>());
  useEffect(() => {
    if (status?.enabled) loadRecordings?.();
  }, [status?.enabled, loadRecordings]);
  const choices = episodes
    .filter((e) => e.lang === "ja")
    .slice()
    .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
  const episode = choices.find((e) => e.id === selected) ?? choices[0];
  async function refresh() {
    try {
      const s = await discoveryStatus();
      if (alive.current) setStatus(s);
    } catch (e) {
      if (alive.current) setError(String(e));
    }
  }
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, []);
  async function scan() {
    if (!episode || !status?.enabled || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setReport(null);
    const day = Math.floor(Date.now() / 86400000);
    const key = `${episode.id}:${episode.createdAtMs}:${day}`;
    attempted.current.set(key, Date.now());
    try {
      const r = await discoverEpisode(episode, items);
      if (alive.current) {
        setReport(r);
        onAdded();
        await refresh();
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  // Once per episode/day on opening review; a failed request backs off rather
  // than starting another expensive model call during every UI render.
  useEffect(() => {
    if (
      saving ||
      !status?.enabled ||
      !status.remaining ||
      !episode ||
      running.current
    )
      return;
    const day = Math.floor(Date.now() / 86400000);
    const key = `${episode.id}:${episode.createdAtMs}:${day}`;
    if (!attempted.current.has(key)) void scan();
  }, [
    saving,
    status?.enabled,
    status?.remaining,
    episode?.id,
    episode?.createdAtMs,
  ]);
  return (
    <section
      aria-label="Extra discoveries"
      className="rounded-2xl border border-border bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Words you may have missed</h2>
        <span className="text-sm text-muted">
          {status ? (
            `${status.used} / 10 today`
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
                value={episode?.id ?? ""}
                onChange={(e) => setSelected(e.target.value)}
                className={
                  "mt-2 block min-h-11 w-full min-w-0 rounded-lg border " +
                  "border-border bg-surface-2 p-2 text-base"
                }
              >
                {choices.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.show} · {e.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="text-sm text-muted">
              A recorded episode with its full subtitles is needed. It will
              appear here after syncing.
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
