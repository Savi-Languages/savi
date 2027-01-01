import { useEffect, useMemo, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { historyTimeline } from "../lib/historyTimeline";
import { api } from "../lib/instances";
import { ReadingRepository } from "../lib/readingRepository";
import type { WatchReviewItem } from "../lib/watchReview";
import { historyCache, historyTime, type Evidence } from "../lib/wordHistory";

export default function VocabularyTimeline({
  selected,
  lines,
  items,
  showSource,
}: {
  selected: WatchReviewItem;
  lines: WatchReviewItem[];
  items: WatchReviewItem[];
  showSource: (index: number, skill?: "reading" | "listening") => void;
}) {
  const { focus: term, lang } = selected;
  const cache = useMemo(() => {
    const repo = new ReadingRepository();
    return historyCache(repo.cache, repo.scope, lang);
  }, [lang]);
  const [events, setEvents] = useState<Evidence[]>([]);
  const [mode, setMode] = useState<"loading" | "online" | "offline">("loading");
  const [message, setMessage] = useState("");
  const [cleared, setCleared] = useState(false);
  const clearing = useRef(false);
  const [ready, setReady] = useState(false);
  const [through, setThrough] = useState<number>();
  const [firstAt, setFirstAt] = useState<number>();
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [asOf, setAsOf] = useState<number>();
  const check = useMemo(() => guardAccount(api), []);
  const path = "/v2/words/" + encodeURIComponent(lang) + "/history";
  useEffect(() => {
    let active = true;
    async function load() {
      const previous = await cache.load(term).catch(() => undefined);
      let boundary = await cache.cutoff(term).catch(() => undefined);
      check();
      if (!active || clearing.current) return;
      setThrough(boundary);
      setEvents(previous ?? []);
      setReady(true);
      try {
        // A cold account may have thousands of distinct forms. Only ask
        // for the next page while this particular word is still open.
        for (let page = 0; page < 8; page++) {
          check();
          const response = await api.postJson<{
            events: Evidence[];
            clearedThrough?: number | null;
            firstAt?: number | null;
            asOf?: number;
            indexing?: boolean;
          }>(path, { term });
          check();
          if (!active || clearing.current) return;
          const { events: remote, clearedThrough, firstAt } = response;
          if (!Array.isArray(remote)) throw Error("History unavailable");
          if (historyTime(clearedThrough))
            boundary = Math.max(boundary ?? 0, clearedThrough);
          const merged = await cache
            .save(term, remote, boundary, response.indexing === true)
            .catch(() => [
              ...(previous ?? []).filter((e) => e.kind === "check"),
              ...remote,
            ]);
          const latestBoundary = await cache
            .cutoff(term)
            .catch(() => undefined);
          check();
          if (!active || clearing.current) return;
          if (latestBoundary !== undefined)
            boundary = Math.max(boundary ?? 0, latestBoundary);
          setThrough(boundary);
          setAsOf(historyTime(response.asOf) ? response.asOf : undefined);
          setFirstAt(
            historyTime(firstAt) &&
              (boundary === undefined || firstAt > boundary)
              ? firstAt
              : undefined,
          );
          setEvents(merged);
          setIndexing(response.indexing === true);
          setMode(response.indexing && page < 7 ? "loading" : "online");
          if (!response.indexing) return;
        }
      } catch {
        check();
        if (active && !clearing.current) setMode("offline");
      }
    }
    void load().catch(() => {
      if (active && !clearing.current) {
        setEvents([]);
        setReady(false);
        setMessage("Account changed. Reopen the word.");
      }
    });
    return () => {
      active = false;
    };
  }, [term, path, cache, attempt, check]);

  async function clearAccount() {
    if (clearing.current || asOf === undefined) return;
    clearing.current = true;
    setSaving(true);
    setMessage("");
    try {
      check();
      const result = await api.postJson<{ clearedThrough: number }>(
        path + "/clear",
        { term, through: asOf },
      );
      check();
      const at = result.clearedThrough;
      if (!historyTime(at) || at <= 0) throw Error("No clear receipt");
      setThrough(at);
      setFirstAt(undefined);
      setEvents([]);
      setConfirming(false);
      setCleared(true);
      try {
        const kept = await cache.save(term, [], at);
        check();
        setEvents(kept);
        setMessage(
          "Timeline cleared. Other devices update when you reopen this " +
            "word online.",
        );
      } catch {
        setMessage(
          "Account timeline cleared. This device couldn’t update its " +
            "offline copy. Reopen the word online.",
        );
      }
    } catch {
      clearing.current = false;
      setMessage(
        "Couldn’t confirm the change. Reopen the word online and try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function clearCache() {
    if (clearing.current) return;
    clearing.current = true;
    try {
      await cache.save(term);
      setEvents([]);
      setCleared(true);
      setMessage(
        "Offline timeline removed. Saved items and scores are unchanged.",
      );
    } catch {
      clearing.current = false;
      setMode("offline");
      setMessage("Couldn’t remove the offline timeline. Try again.");
    }
  }

  const { rows, skills } = historyTimeline(
    selected,
    lines,
    items,
    events,
    through,
  );
  const first = rows.at(-1);
  const latest = rows[0];
  const weak = skills.find((s) => s.latest?.rating === 1);
  if (!ready)
    return (
      <section className="coast-word-timeline" aria-label="Vocabulary timeline">
        <p role="status">{message || "Checking history…"}</p>
      </section>
    );
  return (
    <section className="coast-word-timeline" aria-label="Vocabulary timeline">
      {!cleared && mode === "loading" && <p role="status">Checking history…</p>}
      {!cleared && mode === "offline" && (
        <p>Offline · Showing this device’s history</p>
      )}
      {!cleared && indexing && mode === "online" && (
        <button
          onClick={() => {
            setMode("loading");
            setAttempt((value) => value + 1);
          }}
        >
          Continue finding earlier word forms
        </button>
      )}
      <h3>Recent line checks</h3>
      <dl>
        {skills.map(({ direction, count, result }) => (
          <div key={direction}>
            <dt>{direction === "reading" ? "Reading" : "Listening"}</dt>
            <dd>
              {result}
              {count > 0 &&
                " · " + count + (count === 1 ? " check" : " checks")}
            </dd>
          </div>
        ))}
      </dl>
      <p>
        Latest self-ratings for the selected meaning.
        {skills.some((s) => s.count < 2) && " Too few checks to be sure."}{" "}
        Seeing or hearing a word alone doesn’t show recall.
      </p>
      {weak?.latest && (
        <button onClick={() => showSource(weak.latest.index, weak.direction)}>
          {weak.direction === "listening"
            ? "Try listening again"
            : "Try reading again"}
        </button>
      )}
      {first && latest && (
        <>
          <h3>Recorded encounters</h3>
          <p>
            {firstAt !== undefined && firstAt < first.at
              ? "First recorded " + date(firstAt)
              : "First shown " + date(first.at)}{" "}
            · Latest {date(latest.at)}
          </p>
        </>
      )}
      <ol>
        {rows.map((row) => (
          <li key={row.key}>
            <small>{date(row.at)}</small>
            <strong>{row.text}</strong>
            <span>{row.meaning}</span>
            {row.index !== -1 && (
              <button onClick={() => showSource(row.index)}>
                Show source {row.index + 1}
              </button>
            )}
          </li>
        ))}
      </ol>
      {!cleared && !confirming && events.length > 0 && (
        <>
          <button onClick={() => void clearCache()}>
            Remove offline timeline
          </button>
          <small>
            Removes checks and cached events on this device. Account events can
            return when you reopen the timeline.
          </small>
        </>
      )}
      {!cleared &&
        mode === "online" &&
        asOf !== undefined &&
        rows.length > 0 && (
          <div className="timeline-clear">
            {confirming ? (
              <>
                <p>
                  Clear this word’s timeline across your account? This hides
                  earlier activity on all devices when they reconnect. Saved
                  items, scores and their study records stay in place.
                </p>
                <button disabled={saving} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
                <button disabled={saving} onClick={() => void clearAccount()}>
                  {saving ? "Clearing…" : "Confirm clear"}
                </button>
              </>
            ) : (
              <button onClick={() => setConfirming(true)}>
                Clear account timeline
              </button>
            )}
          </div>
        )}
      {!rows.length && through !== undefined && !message && (
        <p>No activity since this timeline was cleared.</p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function date(at: number) {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
