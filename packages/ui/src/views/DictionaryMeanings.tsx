import { useState } from "react";
import { hiraganaReading } from "@savi/shared/japanese-reading";
import { matchesLanguage } from "../lib/languageTag";
import { partOfSpeechLabel } from "../lib/partOfSpeech";
import type { DictEntry, DictResponse } from "../lib/types";
import "../coast/dictionary-meanings.css";

function otherReadings(readings: string[], selected?: string) {
  const seen = new Set([hiraganaReading(selected?.trim() ?? "")]);
  const result: string[] = [];
  for (const raw of readings) {
    const text = raw.trim();
    const key = hiraganaReading(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function Meanings({
  entry,
  compact,
  lang,
  reading,
}: {
  entry: DictEntry;
  compact: boolean;
  lang: string;
  reading?: string;
}) {
  const japanese = matchesLanguage(lang, "ja");
  const other = japanese
    ? otherReadings(entry.readings, reading)
    : entry.readings.filter((r) => r !== reading);
  const [expanded, setExpanded] = useState(false);
  const groups: { label: string; start: number; meanings: string[] }[] = [];
  const senses = entry.senses.filter((sense) => sense.glosses.length);
  const visible = expanded ? senses : senses.slice(0, compact ? 3 : 4);
  for (const [i, sense] of visible.entries()) {
    const label = compact ? "" : sense.pos.map(partOfSpeechLabel).join(" · ");
    let group = groups.at(-1);
    if (!group || group.label !== label) {
      group = { label, start: i + 1, meanings: [] };
      groups.push(group);
    }
    group.meanings.push(sense.glosses.join(compact ? "; " : ", "));
  }
  return (
    <section className="reader-meanings" aria-label="Dictionary meanings">
      {other.length > 0 && (
        <p className="reading-dict-reading" lang={lang}>
          {japanese && (
            <small lang="en">
              {reading?.trim() ? "Other" : "Dictionary"}{" "}
              {other.length === 1 ? "reading" : "readings"}{" "}
            </small>
          )}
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
      {!compact && senses.length > 4 && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Fewer meanings" : `All ${senses.length} meanings`}
        </button>
      )}
    </section>
  );
}

export default function DictionaryMeanings({
  data,
  compact = false,
  offline = false,
  reading,
}: {
  data: Pick<DictResponse, "lang" | "entries">;
  compact?: boolean;
  offline?: boolean;
  reading?: string;
}) {
  if (!data.entries.length) return null;
  const entries = compact ? data.entries.slice(0, 3) : data.entries;
  return (
    <div className="reader-definitions">
      {entries.map((entry, i) => (
        <Meanings
          compact={compact}
          reading={reading}
          entry={entry}
          lang={data.lang}
          key={i}
        />
      ))}
      {data.lang === "ja" && offline && <small>Offline dictionary</small>}
    </div>
  );
}
