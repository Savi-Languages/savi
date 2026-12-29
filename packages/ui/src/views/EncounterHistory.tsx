import { DefinitionList } from "./DefinitionRow";
import SavedSourceActions from "./SavedSourceActions";
import { useState, useEffect, useRef } from "react";
import { guardAccount } from "../lib/accountSubject";
import { useHistorySource } from "../lib/useHistorySources";
import { historyGroups, sourceType } from "../lib/wordHistory";
import VocabularyTimeline from "./VocabularyTimeline";
import type { WatchReviewItem } from "../lib/watchReview";
import { scheduled, sourceKey } from "../lib/studyProgress";
import type { WordListRow } from "../lib/types";
import { navigate } from "../lib/navigation";
import { speak } from "../lib/speech";
import { api } from "../lib/instances";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import "../coast/encounter.css";

export default function EncounterHistory({
  selected,
  verified,
  remove,
  lang,
  items,
  details,
  openRoute = navigate,
  close,
}: {
  selected: WatchReviewItem;
  verified?: boolean;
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
  const [target, setTarget] = useState<{
    index: number;
    skill?: "reading" | "listening";
  }>();
  const sourceRef = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(3);
  useEffect(() => {
    if (!target) return;
    sourceRef.current?.focus();
    sourceRef.current?.scrollIntoView({ block: "center" });
  }, [target]);
  useEffect(() => {
    let active = true;
    const check = guardAccount(api);
    update(undefined);
    pronounce("");
    setTarget(undefined);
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
  // The displayed bookmark may have a separate review row for this cue.
  const source = sourceKey(selected);
  const targets = [selected, ...items].filter(
    (row) => row.learningKind !== "listening" && sourceKey(row) === source,
  );
  const savedStatus = targets.some((row) => row.feedback === "already_known")
    ? "Known"
    : targets.some(scheduled)
      ? "Learning"
      : "Saved";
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
        <DefinitionList
          items={{
            "In your library": (
              <>
                {lines.length} {lines.length === 1 ? "line" : "lines"}
              </>
            ),
            ...(word && { Encounters: word.exposures }),
            "Study status": word
              ? { known: "Known", word_box: "Learning", new: "Seen once" }[
                  word.bucket
                ]
              : savedStatus,
          }}
        />
        <h3>In your library</h3>
        {lines.slice(0, seen).map((item, index) => (
          <article
            key={item.id}
            tabIndex={-1}
            ref={target?.index === index ? sourceRef : undefined}
          >
            <small>
              Source {index + 1} · {sourceType(item)} ·{" "}
              {new Date(item.createdAtMs).toLocaleDateString()}
            </small>
            <strong>
              {item.learningPoint?.meaning ||
                item.meaning ||
                "Meaning unconfirmed"}
            </strong>
            {target?.index === index && target.skill && (
              <p>
                {target.skill === "listening"
                  ? "Choose Listen. Try to catch the word by ear."
                  : "Choose Read. Recall the meaning before looking it up."}
              </p>
            )}
            <HistorySource
              item={item}
              selected={selected}
              verified={verified}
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
          <VocabularyTimeline
            key={JSON.stringify([selected.lang, term])}
            selected={selected}
            lines={lines}
            items={items}
            showSource={(index, skill) => {
              setSeen((n) => Math.max(n, index + 1));
              setTarget({ index, skill });
            }}
          />
        )}
        <button disabled={!verified} onClick={details}>
          <Icon name="cards" />
          Card details
          <Icon name="forward" />
        </button>
      </div>
    </ReadingDialog>
  );
}

function HistorySource({
  item,
  selected,
  verified,
  ...actions
}: Omit<React.ComponentProps<typeof SavedSourceActions>, "verified"> & {
  selected: WatchReviewItem;
  verified?: boolean;
}) {
  const other = useHistorySource(item === selected ? undefined : item);
  const valid = item === selected ? verified : other;
  return (
    <>
      <HistoryLine item={item} valid={valid} />
      <SavedSourceActions {...actions} item={item} verified={!!valid} />
    </>
  );
}

function HistoryLine({
  item,
  valid,
}: {
  item: WatchReviewItem;
  valid?: boolean;
}) {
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
