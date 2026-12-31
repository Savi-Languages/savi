import SearchField from "./SearchField";
import LoadMore from "./LoadMore";
import { useMemo, useState } from "react";
import type { AnnotatedToken, SidecarLine } from "../lib/types";
import { formatDuration } from "../lib/format";
import ChoiceGroup from "../coast/ChoiceGroup";
import "../coast/episode-find.css";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

import { useSearchList } from "../lib/useSearchReturn";
import type { ReadingRepository } from "../lib/readingRepository";
import { useSearchReadings } from "../lib/useSearchReadings";
import { indexPassage, searchPassages } from "../lib/transcriptSearch";

export default function EpisodeFind({
  repository,
  lines,
  close,
  seek,
  lang,
  current,
  flags,
  annotations,
  translations,
  scope = "episode",
}: {
  repository: ReadingRepository;
  lines: SidecarLine[];
  close: () => void;
  seek: (time: number) => void;
  lang?: string;
  current?: number;
  flags?: ReadonlySet<number>;
  scope?: string;
  translations?: ReadonlyMap<number, string>;
  annotations: ReadonlyMap<number, AnnotatedToken[]>;
}) {
  const { saved, container, open } = useSearchList(scope, true);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [limit, setLimit] = useState(saved?.limit ?? 30);
  const [filter, setFilter] = useState<"all" | "flags">(
    saved?.filter === "flags" ? "flags" : "all",
  );
  const terms = query.trim();
  const withReadings = useSearchReadings(repository, lang ?? "und");
  const rows = useMemo(
    () =>
      lines.map((line) =>
        indexPassage(
          withReadings(line, annotations.get(line.index)),
          line.index,
          lang ?? "und",
          annotations.get(line.index),
          translations?.get(line.index),
        ),
      ),
    [lines, lang, annotations, translations, withReadings],
  );
  const results = useMemo(
    () =>
      searchPassages(
        filter === "flags"
          ? rows.filter((line) => flags?.has(line.index))
          : rows,
        terms,
      ),
    [rows, terms, filter, flags],
  );
  return (
    <ReadingDialog title="Find in episode" onClose={close} sheet>
      <div ref={container} className="coast-episode-find">
        <SearchField
          input={{
            "aria-label": "Search transcript",
            placeholder: "Word, reading or translation",
            value: query,
            onChange: (e) => {
              setQuery(e.target.value);
              setLimit(30);
            },
          }}
        />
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
            onClick={() => {
              open({ query, filter, limit });
              seek(line.startMs!);
            }}
          >
            <small>
              {formatDuration(line.startMs!).padStart(5, "0")}
              {terms && " · " + line.match}
              {line.index === current && <strong>Current</strong>}
              {flags?.has(line.index) && (
                <span role="img" aria-label="Flagged">
                  <Icon name="flag" size={16} />
                </span>
              )}
            </small>
            <span lang={lang}>{line.text}</span>
            {line.match === "Translation" && (
              <small lang="en">{line.translation}</small>
            )}
          </button>
        ))}
        {results.length > limit && (
          <LoadMore count={limit} load={() => setLimit(limit + 30)} />
        )}
      </div>
    </ReadingDialog>
  );
}
