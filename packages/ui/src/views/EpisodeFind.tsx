import LoadMore from "../coast/LoadMore";
import { useMemo, useState } from "react";
import type { AnnotatedToken, SidecarLine } from "../lib/types";
import { formatDuration } from "../lib/format";
import ChoiceGroup from "../coast/ChoiceGroup";
import "../coast/episode-find.css";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

function normalize(value: string) {
  return value
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96));
}

export default function EpisodeFind({
  lines,
  close,
  seek,
  lang,
  current,
  flags,
  annotations,
}: {
  lines: SidecarLine[];
  close: () => void;
  seek: (time: number) => void;
  lang?: string;
  current?: number;
  flags?: ReadonlySet<number>;
  annotations: ReadonlyMap<number, AnnotatedToken[]>;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [filter, setFilter] = useState<"all" | "flags">("all");
  const terms = normalize(query);
  const results = useMemo(
    () =>
      lines.filter((line) => {
        if (filter === "flags" && !flags?.has(line.index)) return false;
        if (!terms || normalize(line.text).includes(terms)) return true;
        const tokens = annotations.get(line.index);
        return (
          tokens &&
          normalize(tokens.map((t) => t.reading || t.text).join("")).includes(
            terms,
          )
        );
      }),
    [lines, terms, filter, annotations, flags],
  );
  return (
    <ReadingDialog title="Find in episode" onClose={close} sheet>
      <div className="coast-episode-find">
        <div className="pref-find">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="Search transcript"
            placeholder="Word or reading"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(30);
            }}
          />
        </div>
        <ChoiceGroup
          kind="filter"
          label="Transcript lines"
          value={filter}
          options={[
            { label: "All lines", value: "all" },
            { label: "Flagged", value: "flags" },
          ]}
          onChange={(value) => {
            setFilter(value);
            setLimit(30);
          }}
        />
        <p role="status">
          {results.length === 0
            ? filter === "flags" && !terms
              ? "No lines flagged this session"
              : "No matches"
            : results.length + (results.length === 1 ? " line" : " lines")}
        </p>
        {results.slice(0, limit).map((line) => (
          <button
            type="button"
            className="coast-episode-hit"
            key={line.index}
            aria-current={line.index === current ? "true" : undefined}
            onClick={() => seek(line.startMs)}
          >
            <small>
              {formatDuration(line.startMs).padStart(5, "0")}
              {line.index === current && <strong>Current</strong>}
              {flags?.has(line.index) && (
                <span role="img" aria-label="Flagged">
                  <Icon name="flag" size={16} />
                </span>
              )}
            </small>
            <span lang={lang}>{line.text}</span>
          </button>
        ))}
        {results.length > limit && (
          <LoadMore count={limit} load={() => setLimit(limit + 30)} />
        )}
      </div>
    </ReadingDialog>
  );
}
