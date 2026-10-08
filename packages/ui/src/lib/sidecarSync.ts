// Active-line resolution over the condensed-timeline sidecar.
// Ported from ondoku's alignment.ts (findActiveWord / findActiveSentence):
// "last entry whose start <= t" is the core rule there; here it is a binary
// search (sidecars can be thousands of lines) plus an explicit linger window
// so the highlight does not vanish the instant a line ends.

import type { SidecarLine } from "./types";

/**
 * How long (ms) a finished line keeps being reported as active inside a gap.
 */
export const DEFAULT_LINGER_MS = 1500;

/**
 * Grace window (ms): "previous" pressed right after a line started goes one
 * line further back.
 */
export const DEFAULT_PREV_GRACE_MS = 800;

/**
 * Binary search for the index of the last line whose startMs <= tMs.
 * Returns -1 when tMs is before every line. Assumes lines sorted by startMs
 * (the daemon emits them in condensed-timeline order).
 */
export function lastLineStartingAtOrBefore(
  lines: SidecarLine[],
  tMs: number,
): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * The line to highlight at condensed time tMs.
 *
 * - Inside a line (startMs inclusive, endMs exclusive): that line.
 * - In a gap after a line: the previous line "lingers" for up to lingerMs
 *   past its endMs, then -1.
 * - Before the first line, or deep inside a gap: -1.
 */
export function findActiveLineIndex(
  lines: SidecarLine[],
  tMs: number,
  lingerMs: number = DEFAULT_LINGER_MS,
): number {
  const i = lastLineStartingAtOrBefore(lines, tMs);
  if (i === -1) return -1;
  const line = lines[i];
  if (tMs < line.endMs) return i;
  return tMs - line.endMs <= lingerMs ? i : -1;
}

/** startMs of the first line strictly after tMs, or null when there is none. */
export function nextLineStart(
  lines: SidecarLine[],
  tMs: number,
): number | null {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs > tMs) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans === -1 ? null : lines[ans].startMs;
}

/**
 * Seek target for a "previous line" press at tMs.
 *
 * Classic player semantics: well into a line, restart it; within graceMs of
 * its start, go to the line before. Returns null before the first line.
 */
export function prevLineStart(
  lines: SidecarLine[],
  tMs: number,
  graceMs: number = DEFAULT_PREV_GRACE_MS,
): number | null {
  // Last line whose startMs is strictly before tMs.
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs < tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans === -1) return null;
  if (tMs - lines[ans].startMs <= graceMs && ans > 0)
    return lines[ans - 1].startMs;
  return lines[ans].startMs;
}
