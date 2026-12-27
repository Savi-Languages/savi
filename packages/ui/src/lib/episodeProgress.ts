import { studyForm } from "./studyFrequency";
import { generatedReason, scheduled } from "./studyProgress";
import type { WatchReviewItem } from "./watchReview";
import type { SidecarLine } from "./types";

/**
 * A batch can finish partway through a line. Revisit that line,
 * skipping confirmed words.
 */
export function episodeProgress(
  rows: Iterable<WatchReviewItem>,
  episodeId: string,
  lang: string,
  lines: SidecarLine[],
) {
  const exclude = new Set<string>();
  const checkpoints = new Set<number>();
  for (const row of rows) {
    if (row.lang !== lang || row.learningKind === "listening") continue;
    const word = studyForm(row.focus);
    if (!word) continue;
    const same = row.episodeId === episodeId;
    const generated = same && row.reason === generatedReason;
    // Saving the context and admitting the word are separate requests. A
    // failed admission
    // leaves a bookmark that the next attempt should promote, not skip or
    // duplicate.
    if (
      generated &&
      row.state === "bookmark" &&
      !row.dismissed &&
      !row.feedback &&
      !row.admittedAtMs
    )
      continue;
    if (same || row.feedback === "already_known" || scheduled(row))
      exclude.add(word);
    if (generated) checkpoints.add(row.lineStartMs);
  }
  let startIndex = 0;
  for (let i = lines.length - 1; i > 0; i--) {
    if (checkpoints.has(lines[i].sourceStartMs)) {
      startIndex = i;
      while (
        startIndex > 0 &&
        lines[startIndex - 1].sourceStartMs === lines[i].sourceStartMs
      )
        startIndex--;
      break;
    }
  }
  return { exclude, startIndex };
}
