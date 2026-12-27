import { useEffect, useState, type ReactNode } from "react";
import { api } from "../lib/instances";
import type { DictResponse, WordListRow } from "../lib/types";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import DictionarySheet from "./DictionarySheet";

export default function WordRecall({
  word,
  percent,
  lang,
  play,
  close,
  due,
  last,
  children,
}: {
  word: WordListRow;
  percent: number;
  lang: string;
  play: (text: string) => void;
  close: () => void;
  due: string;
  last: string;
  children: ReactNode;
}) {
  const [data, setData] = useState<DictResponse | null>();
  const [expanded, setExpanded] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    api.getDict(lang, word.lemma).then(
      (d) => {
        if (active) setData(d);
      },
      () => {
        if (active) setData(null);
      },
    );
    return () => {
      active = false;
    };
  }, [word.lemma, lang, retry]);
  const entry = data?.entries[0];
  const reading = entry?.readings[0];
  return (
    <ReadingDialog title="Word progress" page heading="" onClose={close}>
      <section className="coast-progress">
        <div className="progress-heading">
          <h1>Word progress</h1>
          <button
            className="progress-toggle"
            aria-label="Dictionary meanings"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon name="book" size={20} />
          </button>
        </div>
        <div className="recall-word">
          <strong lang={lang}>{word.lemma}</strong>
          {reading !== word.lemma && <span>{reading}</span>}
          <button
            className="progress-toggle"
            aria-label="Play word"
            onClick={() => play(reading || word.lemma)}
          >
            <Icon name="volume" size={20} />
          </button>
        </div>
        {data === null ? (
          <button className="progress-link" onClick={() => refresh(retry + 1)}>
            Retry dictionary
          </button>
        ) : !data ? (
          <p role="status">Loading definition…</p>
        ) : !entry ? (
          <p>No dictionary entry available.</p>
        ) : (
          <p>{entry.senses[0]?.glosses.join(", ")}</p>
        )}
        <div className="progress-card">
          <div className="progress-heading">
            <strong>Estimated recall</strong>
            <b>{percent}%</b>
          </div>
          <div className="progress-meter">
            <i style={{ width: percent + "%" }} />
          </div>
          <p>Recall falls over time and rises after another encounter.</p>
        </div>
        <div className="progress-gain">
          Encounters
          <b>
            {word.exposures} over {word.exposureDays}{" "}
            {word.exposureDays === 1 ? "day" : "days"}
          </b>
        </div>
        <div className="progress-gain">
          Last seen<b className="recall-date">{last}</b>
        </div>
        <div className="progress-gain">
          Next review<b className="recall-date">{due}</b>
        </div>
        {word.stability !== null && (
          <div className="recall-metric">
            <Icon name="clock" size={20} />
            <strong>
              Stability · {Number(word.stability.toFixed(1))} days
            </strong>
            <p>Estimated time until recall falls to 90%.</p>
          </div>
        )}
        {word.urgency !== null && (
          <div className="recall-metric">
            <Icon name="waveform" size={20} />
            <strong>Urgency · {word.urgency.toFixed(2)}</strong>
            <p>The relative benefit of reviewing this word now.</p>
          </div>
        )}
        {word.difficulty !== null && (
          <div className="recall-metric">
            <Icon name="cards" size={20} />
            <strong>Difficulty · {word.difficulty.toFixed(1)} / 10</strong>
            <p>How hard this word has been to remember.</p>
          </div>
        )}
        <details>
          <summary>Learning estimates and history</summary>
          {children}
        </details>
      </section>
      {expanded && data && entry && (
        <DictionarySheet
          data={data}
          word={word.lemma}
          reading={reading}
          audio={
            <button
              aria-label="Play word"
              onClick={() => play(reading || word.lemma)}
            >
              <Icon name="volume" />
            </button>
          }
          close={() => setExpanded(false)}
        />
      )}
    </ReadingDialog>
  );
}
