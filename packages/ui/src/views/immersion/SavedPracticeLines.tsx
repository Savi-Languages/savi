import { useMemo } from "react";
import { hasReviewTiming } from "../../lib/spotifySource";
import type { studyProgress } from "../../lib/studyProgress";
import type { SidecarLine } from "../../lib/types";
import { locateReviewLine } from "../../lib/watchReview";

type History = ReturnType<typeof studyProgress>;

function savedLines(
  history: History,
  episodeId: string,
  lang: string,
  lines: SidecarLine[],
) {
  const byTime = new Map<number, SidecarLine[]>();
  for (const line of lines) {
    const group = byTime.get(line.sourceStartMs);
    if (group) group.push(line);
    else byTime.set(line.sourceStartMs, [line]);
  }
  const matches = new Set<SidecarLine>();
  for (const item of history.bookmarkedItems()) {
    if (
      item.episodeId !== episodeId ||
      item.lang !== lang ||
      !hasReviewTiming(item) ||
      !item.lineText.trim()
    )
      continue;
    const group = byTime.get(item.lineStartMs);
    if (!group) continue;
    const line = locateReviewLine(group, item.lineStartMs, item.lineText);
    if (line) matches.add(line);
  }
  // Selection uses the array position, even when cue IDs are sparse.
  return lines.flatMap((line, i) => (matches.has(line) ? [i] : []));
}

export default function SavedPracticeLines({
  history,
  episodeId,
  lang,
  lines,
  index,
  revealed,
  select,
  busy,
}: {
  history: History;
  episodeId: string;
  lang: string;
  lines: SidecarLine[];
  index: number;
  revealed: boolean;
  select(index: number): void;
  busy: boolean;
}) {
  const version = history.snapshot();
  const choices = useMemo(
    () => savedLines(history, episodeId, lang, lines),
    [history, version, episodeId, lang, lines],
  );
  if (!choices.length) return null;
  return (
    <label className="practice-recording">
      Saved lines
      <select
        aria-label="Saved lines"
        value={choices.includes(index) ? index : ""}
        disabled={busy}
        onChange={(e) => select(Number(e.target.value))}
      >
        <option value="" disabled>
          Choose a saved line
        </option>
        {choices.map((i) => (
          <option key={i} value={i} lang={revealed ? lang : undefined}>
            {revealed ? `${i + 1} · ${lines[i].text}` : `Line ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  );
}
