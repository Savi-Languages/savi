import { useState } from "react";
import { partOfSpeechLabel } from "../lib/partOfSpeech";
import type { DictEntry, DictResponse } from "../lib/types";
import "../coast/dictionary-meanings.css";

function Meanings({
  entry,
  lang,
  reading,
}: {
  entry: DictEntry;
  lang: string;
  reading?: string;
}) {
  const other = entry.readings.filter((r) => r !== reading);
  const [expanded, setExpanded] = useState(false);
  const groups: { label: string; start: number; meanings: string[] }[] = [];
  const senses = entry.senses.filter((sense) => sense.glosses.length);
  for (const [i, sense] of (expanded ? senses : senses.slice(0, 4)).entries()) {
    const label = sense.pos.map(partOfSpeechLabel).join(" · ");
    let group = groups.at(-1);
    if (!group || group.label !== label) {
      group = { label, start: i + 1, meanings: [] };
      groups.push(group);
    }
    group.meanings.push(sense.glosses.join(", "));
  }
  return (
    <section className="reader-meanings" aria-label="Dictionary meanings">
      {other.length > 0 && (
        <p className="reading-dict-reading" lang={lang}>
          {other.join(" · ")}
        </p>
      )}
      {groups.map(({ label, start, meanings }) => (
        <div key={start}>
          {label && <h3>{label}</h3>}
          <ol start={start}>
            {meanings.map((meaning, i) => (
              <li key={i}>{meaning}</li>
            ))}
          </ol>
        </div>
      ))}
      {senses.length > 4 && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Fewer meanings" : `All ${senses.length} meanings`}
        </button>
      )}
    </section>
  );
}

export default function DictionaryMeanings({
  data,
  offline = false,
  reading,
}: {
  data: Pick<DictResponse, "lang" | "entries">;
  offline?: boolean;
  reading?: string;
}) {
  if (!data.entries.length) return null;
  return (
    <div className="reader-definitions">
      {data.entries.map((entry, i) => (
        <Meanings reading={reading} entry={entry} lang={data.lang} key={i} />
      ))}
      {data.lang === "ja" && offline && <small>Offline dictionary</small>}
    </div>
  );
}
