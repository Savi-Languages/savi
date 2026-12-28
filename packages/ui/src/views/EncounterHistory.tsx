import { useState, useEffect } from "react";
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
  lang,
  items,
  details,
  openRoute = navigate,
  close,
}: {
  selected: WatchReviewItem;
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
  useEffect(() => {
    let active = true;
    void api
      .wordsList(lang, { q: term })
      .then((data) => {
        if (active) update(data.words.find((w) => w.lemma === term));
      })
      .catch(() => {});
    void api
      .getDict(lang, term)
      .then((data) => {
        if (active) pronounce(data.entries[0]?.readings[0] ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lang, term]);
  const entries = items.filter(
    (i) => i.focus === term && i.lang === selected.lang,
  );
  const lines = Array.from(
    new Map(
      entries.map((i) => [
        JSON.stringify([i.episodeId, i.lineStartMs, i.lineText]),
        i,
      ]),
    ).values(),
  );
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
        {lines.map((item) => {
          const source = /^reading:([0-9a-f-]{36}):(\d+)$/i.exec(
            item.episodeId,
          );
          const start = (listen: boolean) => {
            if (!source) return;
            close();
            openRoute({
              page: "reading",
              bookId: source[1],
              encounter: {
                listen,
                index: Number(source[2]),
                text: item.lineText,
              },
            });
          };
          const time = Math.floor(item.lineStartMs / 1000);
          return (
            <article key={item.id}>
              <strong lang={lang}>{item.lineText}</strong>
              <small>
                {item.episodeTitle}
                {Number.isFinite(time) &&
                  item.textTiming !== "untimed" &&
                  " · " +
                    String(Math.floor(time / 60)).padStart(2, "0") +
                    ":" +
                    String(time % 60).padStart(2, "0")}
              </small>
              {source && (
                <div>
                  <button onClick={() => start(false)}>
                    Read <Icon name="book" size={16} />
                  </button>
                  {item.textTiming !== "untimed" &&
                    item.lineEndMs > item.lineStartMs && (
                      <button onClick={() => start(true)}>
                        Listen <Icon name="headphones" size={16} />
                      </button>
                    )}
                </div>
              )}
            </article>
          );
        })}
        <button aria-expanded={timeline} onClick={() => setTimeline(!timeline)}>
          <Icon name="clock" />
          Vocabulary timeline
          <Icon name="forward" />
        </button>
        {timeline && (
          <ol>
            {entries.map((i) => (
              <li key={i.id}>
                {new Date(i.createdAtMs).toLocaleDateString()} ·{" "}
                {i.episodeTitle} ·{" "}
                {
                  {
                    bookmark: "Saved",
                    hover: "Looked up",
                    learn: "Learning",
                    discovery: "Discovered",
                    refresh: "Reviewed",
                  }[i.kind]
                }
              </li>
            ))}
          </ol>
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
