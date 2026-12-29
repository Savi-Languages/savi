import type { ReadingSentence } from "./document";

export type PassageTiming = Pick<
  ReadingSentence,
  "startMs" | "endMs" | "sourceCue"
>;

export function samePassageTiming(a: PassageTiming, b: PassageTiming) {
  return (
    a.startMs === b.startMs &&
    a.endMs === b.endMs &&
    a.sourceCue?.index === b.sourceCue?.index &&
    a.sourceCue?.startMs === b.sourceCue?.startMs &&
    a.sourceCue?.endMs === b.sourceCue?.endMs
  );
}

export function hasAudioTiming(line: PassageTiming) {
  return (
    line.startMs != null &&
    line.endMs != null &&
    Number.isSafeInteger(line.startMs) &&
    Number.isSafeInteger(line.endMs) &&
    line.startMs >= 0 &&
    line.endMs > line.startMs
  );
}

// Cache subtree end times so a shorter overlapping cue cannot hide an
// earlier cue, and a lookup can skip expired subtrees.
const timeIndexes = new WeakMap<
  readonly { startMs?: number; endMs?: number }[],
  { indices: number[]; maxEnds: Float64Array; leaves: number }
>();
export function activeReadingIndex(
  spans: readonly { startMs?: number; endMs?: number }[],
  time: number,
): number {
  if (!Number.isFinite(time)) return -1;
  let index = timeIndexes.get(spans);
  if (!index) {
    const indices = spans.flatMap((s, i) =>
      s.startMs === undefined ? [] : [i],
    );
    const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, indices.length)));
    const maxEnds = new Float64Array(leaves * 2).fill(-Infinity);
    indices.forEach((i, leaf) => {
      maxEnds[leaves + leaf] = spans[i].endMs!;
    });
    for (let i = leaves - 1; i > 0; i--)
      maxEnds[i] = Math.max(maxEnds[i * 2], maxEnds[i * 2 + 1]);
    index = { indices, maxEnds, leaves };
    timeIndexes.set(spans, index);
  }
  const { indices, maxEnds, leaves } = index;
  function find(node: number, first: number, size: number): number {
    if (
      first >= indices.length ||
      maxEnds[node] <= time ||
      spans[indices[first]].startMs! > time
    )
      return -1;
    if (size === 1) return indices[first];
    const half = size / 2;
    const later = find(node * 2 + 1, first + half, half);
    return later === -1 ? find(node * 2, first, half) : later;
  }
  return find(1, 0, leaves);
}

export function mostRecentReadingIndex(
  spans: readonly { startMs?: number; endMs?: number }[],
  time: number,
): number {
  if (!Number.isFinite(time)) return -1;
  if (!timeIndexes.has(spans)) activeReadingIndex(spans, time);
  const { indices } = timeIndexes.get(spans)!;
  let lo = 0;
  let hi = indices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[indices[mid]].startMs! <= time) lo = mid + 1;
    else hi = mid;
  }
  return indices[lo - 1] ?? -1;
}
