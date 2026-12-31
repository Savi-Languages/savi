import type { WatchReviewItem } from "./watchReview";
import {
  checkResult,
  historySense,
  sameHistoryLine,
  timeline,
  type Evidence,
} from "./wordHistory";

function meaning(item: WatchReviewItem) {
  return item.learningPoint?.meaning || item.meaning || "Meaning unconfirmed";
}

export function historyTimeline(
  selected: WatchReviewItem,
  lines: WatchReviewItem[],
  items: WatchReviewItem[],
  events: Evidence[],
  clearedThrough?: number,
) {
  const byId = new Map(
    items
      .filter((i) => i.lang === selected.lang && i.focus === selected.focus)
      .map((i) => [i.id, i]),
  );
  const graded = timeline(events)
    .filter((e) => clearedThrough === undefined || e.at > clearedThrough)
    .map((event) => {
      const id = event.kind === "check" ? event.itemId : undefined;
      // The server gives a listening child its parent's ID plus this suffix.
      // It deliberately excludes unsaved children from the Saved response.
      const parent =
        event.direction === "listening" && id?.endsWith(":listening")
          ? byId.get(id.slice(0, -":listening".length))
          : undefined;
      const original = parent ?? (id ? byId.get(id) : undefined);
      // A listening child and a bookmark may share the same displayed cue.
      // Never infer a source from the word, a timestamp or the gloss alone.
      const index = original
        ? lines.findIndex(
            (line) =>
              historySense(original) === historySense(line) &&
              sameHistoryLine(original, line),
          )
        : -1;
      return {
        ...event,
        key: event.kind + ":" + event.id,
        index,
        meaning: original
          ? meaning(original)
          : event.meaning || "Meaning unconfirmed",
      };
    });
  const saved = lines.flatMap((line, index) => {
    if (clearedThrough !== undefined && line.createdAtMs <= clearedThrough)
      return [];
    if (!Number.isFinite(new Date(line.createdAtMs).getTime())) return [];
    return [
      {
        key: "source:" + line.id,
        index,
        at: line.createdAtMs,
        text:
          line.kind === "hover"
            ? "Looked up"
            : line.episodeId.startsWith("reading:")
              ? "Saved while reading"
              : "Saved from a recording",
        meaning: meaning(line),
      },
    ];
  });
  const rows = [...saved, ...graded].sort(
    (a, b) => b.at - a.at || a.key.localeCompare(b.key),
  );
  const sense = historySense(selected);
  const checks = graded.filter((e) => {
    if (e.kind !== "check" || e.index === -1) return false;
    const line = lines[e.index];
    return (
      historySense(line) === sense &&
      (selected.learningPoint?.id ||
        selected.meaning?.trim() ||
        sameHistoryLine(selected, line))
    );
  });
  const skills = (["reading", "listening"] as const).map((direction) => {
    const ratings = checks.filter((e) => e.direction === direction);
    const latest = ratings[0];
    return {
      direction,
      count: ratings.length,
      result: latest ? checkResult(latest.rating) : "No recent check",
      latest,
    };
  });
  return { rows, skills };
}
