import type { TakeSummary } from "./types";

export type Section = { start: number; end: number; id: string | null };

// Split at each boundary. Only the first enabled take covering a span wins.
export function captureCoverage(takes: TakeSummary[], duration: number) {
  const spans = takes.flatMap((t) =>
    t.enabled
      ? t.coveredRanges
          .map(([a, b]) => ({
            id: t.takeId,
            start: Math.max(0, a),
            end: Math.min(duration, b),
          }))
          .filter((s) => s.end > s.start)
      : [],
  );
  const bounds = Array.from(
    new Set([0, duration, ...spans.flatMap((s) => [s.start, s.end])]),
  ).sort((a, b) => a - b);
  const result: Section[] = [];
  for (let i = 1; i < bounds.length; i++) {
    const start = bounds[i - 1],
      end = bounds[i];
    const id = spans.find((s) => s.start <= start && s.end >= end)?.id ?? null;
    const previous = result[result.length - 1];
    if (previous?.id === id) previous.end = end;
    else result.push({ start, end, id });
  }
  return result;
}
