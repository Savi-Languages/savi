import { useEffect, useMemo, useRef, useState } from "react";
import { guardAccount } from "../lib/accountSubject";
import { historyTimeline } from "../lib/historyTimeline";
import { api } from "../lib/instances";
import { ReadingRepository } from "../lib/readingRepository";
import type { WatchReviewItem } from "../lib/watchReview";
import { historyCache, type Evidence } from "../lib/wordHistory";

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
  useEffect(() => {
    const check = guardAccount(api);
    let active = true;
    async function load() {
      const previous = await cache.load(term).catch(() => undefined);
      check();
      if (!active || clearing.current) return;
      setEvents(previous ?? []);
      try {
        const { events: remote } = await api.postJson<{ events: Evidence[] }>(
          "/v2/words/" + encodeURIComponent(lang) + "/history",
          { term },
        );
        check();
        if (!active || clearing.current) return;
        if (!Array.isArray(remote)) throw Error("History unavailable");
        const merged = await cache
          .save(term, remote)
          .catch(() => [
            ...(previous ?? []).filter((event) => event.kind === "check"),
            ...remote.filter((event) => event?.kind !== "check"),
          ]);
        check();
        if (!active || clearing.current) return;
        setEvents(merged);
        setMode("online");
      } catch {
        check();
        if (active && !clearing.current) setMode("offline");
      }
    }
    void load().catch(() => {
      // A changed account can invalidate both the cache and the live request.
      if (active && !clearing.current) {
        setEvents([]);
        setMode("offline");
      }
    });
    return () => {
      active = false;
    };
  }, [term, lang, cache]);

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

  const { rows, skills } = historyTimeline(selected, lines, items, events);
  const first = rows.at(-1);
  const latest = rows[0];
  const weak = skills.find((s) => s.latest?.rating === 1);
  return (
    <section className="coast-word-timeline" aria-label="Vocabulary timeline">
      {!cleared && mode === "loading" && <p role="status">Checking history…</p>}
      {!cleared && mode === "offline" && (
        <p>Offline · Showing this device’s history</p>
      )}
      <h3>Recent line checks on this device</h3>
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
            First shown {date(first.at)} · Latest {date(latest.at)}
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
      {!cleared && events.length > 0 && (
        <>
          <button onClick={() => void clearCache()}>
            Remove offline timeline
          </button>
          <small>
            Removes local checks and cached events for this word. Account events
            can return when you reopen the timeline.
          </small>
        </>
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
