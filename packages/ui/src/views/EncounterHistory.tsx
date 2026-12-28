import SavedSourceActions from "./SavedSourceActions";
import { useState, useEffect } from "react";
import { guardAccount } from "../lib/accountSubject";
import { ReadingRepository } from "../lib/readingRepository";
import {
  historyCache,
  historyGroups,
  historyLine,
  timeline as evidenceTimeline,
  type Evidence,
} from "../lib/wordHistory";
import type { WatchReviewItem } from "../lib/watchReview";
import type { WordListRow } from "../lib/types";
import { navigate } from "../lib/navigation";
import { speak } from "../lib/speech";
import { api } from "../lib/instances";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import "../coast/encounter.css";

export default function EncounterHistory({
  selected,
  remove,
  lang,
  items,
  details,
  openRoute = navigate,
  close,
}: {
  selected: WatchReviewItem;
  remove?: (item: WatchReviewItem) => Promise<void>;
  items: WatchReviewItem[];
  lang: string;
  openRoute?: typeof navigate;
  details(): void;
  close(): void;
}) {
  const term = selected.focus;
  const [word, update] = useState<WordListRow>();
  const [reading, pronounce] = useState("");
  const [timeline, setTimeline] = useState(false);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [offline, setOffline] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [message, setMessage] = useState("");
  const [seen, setSeen] = useState(3);
  useEffect(() => {
    if (!timeline) return;
    const check = guardAccount(api);
    let active = true;
    const cache = historyCacheFor(lang);
    async function load() {
      try {
        const { events } = await api.postJson<{ events: Evidence[] }>(
          "/v2/words/" + encodeURIComponent(lang) + "/history",
          { term },
        );
        check();
        if (!active || !Array.isArray(events)) return;
        setEvidence(events);
        setOffline(false);
        await cache.save(term, events).catch(() => {});
      } catch {
        const records = await cache.load(term).catch(() => undefined);
        check();
        if (!active) return;
        setOffline(true);
        setEvidence(records ?? []);
      }
    }
    void load().catch(() => {});
    return () => {
      active = false;
    };
  }, [lang, term, timeline]);
  async function clearCache() {
    try {
      await historyCacheFor(lang).save(term);
      setCleared(true);
      setMessage("Offline timeline removed from this device.");
      if (offline) setEvidence([]);
    } catch {
      setMessage("Couldn’t remove the offline timeline. Try again.");
    }
  }
  useEffect(() => {
    let active = true;
    const check = guardAccount(api);
    update(undefined);
    pronounce("");
    setEvidence([]);
    setCleared(false);
    setMessage("");
    setSeen(3);
    void api
      .wordsList(lang, { q: term })
      .then((data) => {
        check();
        if (active) update(data.words.find((w) => w.lemma === term));
      })
      .catch(() => {});
    void api
      .getDict(lang, term)
      .then((data) => {
        check();
        if (active) pronounce(data.entries[0]?.readings[0] ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lang, term]);
  const groups = historyGroups(items, term, selected.lang);
  const lines = groups.flat();
  return (
    <ReadingDialog sheet title="Encounter history" onClose={close}>
      <div className="encounter">
        <header>
          <strong lang={lang}>{term}</strong>
          <span>{reading}</span>
          <button
            aria-label="Play word"
            onClick={() => speak(reading || term, lang)}
          >
            <Icon name="volume" />
          </button>
        </header>
        <dl>
          <div>
            <dt>In your library</dt>
            <dd>
              {lines.length} {lines.length === 1 ? "line" : "lines"}
            </dd>
          </div>
          {word && (
            <div>
              <dt>Encounters</dt>
              <dd>{word.exposures}</dd>
            </div>
          )}
          <div>
            <dt>Study status</dt>
            <dd>
              {word
                ? { known: "Known", word_box: "Learning", new: "Seen once" }[
                    word.bucket
                  ]
                : selected.state === "scheduled"
                  ? "Learning"
                  : "Saved"}
            </dd>
          </div>
        </dl>
        <h3>In your library</h3>
        {lines.slice(0, seen).map((item) => (
          <article key={item.id}>
            <strong>
              {item.learningPoint?.meaning ||
                item.meaning ||
                "Meaning unconfirmed"}
            </strong>
            <HistorySource item={item} />
            <SavedSourceActions
              item={item}
              close={close}
              openRoute={openRoute}
              remove={remove ? () => remove(item) : undefined}
            />
          </article>
        ))}
        {lines.length > seen && (
          <button onClick={() => setSeen((n) => n + 5)}>More sources</button>
        )}
        <button aria-expanded={timeline} onClick={() => setTimeline(!timeline)}>
          <Icon name="clock" />
          Vocabulary timeline
          <Icon name="forward" />
        </button>
        {timeline && (
          <>
            <p>
              {offline && "Offline copy. "}
              Encounters show where you met a word. Only ratings show recall.
            </p>
            <ol>
              {lines.map((i) => (
                <li key={i.id}>
                  {new Date(i.createdAtMs).toLocaleDateString()} ·{" "}
                  {i.episodeId.startsWith("reading:")
                    ? "Saved while reading"
                    : i.kind === "hover"
                      ? "Looked up"
                      : "Saved"}
                </li>
              ))}
              {evidenceTimeline(evidence).map((event) => (
                <li key={event.kind + event.id}>
                  {new Date(event.at).toLocaleDateString()} · {event.text}
                  <small>{event.meaning || "Meaning unconfirmed"}</small>
                </li>
              ))}
            </ol>
            {!cleared && evidence.length > 0 && (
              <button onClick={() => void clearCache()}>
                Remove offline timeline
              </button>
            )}
            {message && <p role="status">{message}</p>}
          </>
        )}
        <button onClick={details}>
          <Icon name="cards" />
          Card details
          <Icon name="forward" />
        </button>
      </div>
    </ReadingDialog>
  );
}

function historyCacheFor(lang: string) {
  const repo = new ReadingRepository();
  return historyCache(repo.cache, repo.scope, lang);
}

function HistorySource({ item }: { item: WatchReviewItem }) {
  const [valid, setValid] = useState<boolean>();
  useEffect(() => {
    let live = true;
    let version = 0;
    const check = () => {
      const id = ++version;
      setValid(undefined);
      void historyLine(item)
        .catch(() => false)
        .then((ok) => {
          if (live && id === version) setValid(ok);
        });
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
  }, [item]);
  if (!valid)
    return (
      <small>
        {valid === false
          ? "Source unavailable on this device"
          : "Checking source…"}
      </small>
    );
  const time = Math.floor(item.lineStartMs / 1000);
  return (
    <>
      <span lang={item.lang}>{item.lineText}</span>
      <small>
        {item.episodeTitle}
        {Number.isFinite(time) &&
          item.textTiming !== "untimed" &&
          " · " +
            Math.floor(time / 60) +
            ":" +
            String(time % 60).padStart(2, "0")}
      </small>
    </>
  );
}
