import { formatDuration } from "../../lib/format";
import type { TakeSummary } from "../../lib/types";

export function clock(ms: number) {
  return formatDuration(ms).padStart(5, "0");
}
export function interval(t: TakeSummary) {
  const first = t.coveredRanges[0];
  if (!first) return "No audio";
  return (
    clock(first[0]) +
    " – " +
    clock(first[1]) +
    (t.coveredRanges.length > 1 ? " +" + (t.coveredRanges.length - 1) : "")
  );
}
/** A horizontal bar showing a take's covered media-time ranges over the
 * episode's full known length. Dim when the take is disabled. */
export function CoverageBar({
  ranges,
  max,
  on,
}: {
  ranges: [number, number][];
  max: number;
  on: boolean;
}) {
  const span = Math.max(1, max);
  return (
    <div className="cov-bar" aria-hidden="true">
      {ranges.map(([start, end], i) => (
        <span
          key={i}
          className={["cov-seg", on ? "" : "off"].filter(Boolean).join(" ")}
          style={{
            left: `${(start / span) * 100}%`,
            width: `${(Math.max(0, end - start) / span) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
