// What the streaming player (streamingAudio.ts) fetches next, and what it lets
// go — pure functions over the episode's fragment layout and the element's
// buffered ranges.
//
// Every decision is made from what is ACTUALLY buffered at that moment, never
// from a record of what was fetched. A seek, an eviction by the browser
// (Safari's ManagedMediaSource evicts on its own), an aborted request — all
// look the same here: a gap where the playhead needs audio.

import type { FragmentIndex } from "./mp4Index";

/** Where each fragment starts, in seconds and in bytes. */
export interface StreamLayout {
  /** Fragment start times, seconds, ascending. */
  starts: number[];
  /** Absolute byte offset of each fragment's `moof`. */
  offsets: number[];
  /** First byte past the media (the trailing `mfra`'s offset). */
  mediaEnd: number;
  /** The episode's length, seconds. */
  duration: number;
  /** Actual end of the last append when the length was an estimate. */
  measuredEnd?: number;
}

export interface FetchOptions {
  /** Keep this much audio buffered ahead of the playhead. */
  lookaheadSec: number;
  /** Byte budget of one request while playing from a buffered range. */
  chunkBytes: number;
  /** Byte budget when the playhead has NO audio (start, seek, stall): small,
   *  so sound begins as soon as possible. At least one fragment regardless. */
  startBytes: number;
}

/** One request: fragments `[first, end)` = bytes `[start, endByte]`. */
export interface FetchPlan {
  first: number;
  end: number;
  start: number;
  endByte: number;
}

/** Buffered ranges closer than this are treated as one: AAC frame rounding
 *  leaves hairline gaps at fragment boundaries. */
const JOIN_SEC = 0.1;
/** A buffered edge within this of a fragment start counts as reaching it. */
const EDGE_SLACK_SEC = 0.05;

function merged(ranges: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + JOIN_SEC) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Probe inside the last fragment. It can be just one AAC frame, shorter
 * than the rounding tolerance used at ordinary fragment boundaries. */
export function hasFinalFragment(
  layout: StreamLayout,
  ranges: Array<[number, number]>,
): boolean {
  const last = layout.starts[layout.starts.length - 1];
  const duration = layout.measuredEnd ?? layout.duration;
  const probe = last + Math.min(EDGE_SLACK_SEC, (duration - last) / 2);
  return ranges.some(([s, e]) => s <= probe && e > probe);
}

/** The next request to make, or `null` when nothing is needed right now. */
export function planFetch(
  layout: StreamLayout,
  buffered: Array<[number, number]>,
  t: number,
  opts: FetchOptions,
): FetchPlan | null {
  const { starts, offsets, mediaEnd } = layout;
  const duration = layout.measuredEnd ?? layout.duration;
  const n = starts.length;
  if (n === 0) return null;
  const ranges = merged(buffered);
  const here = ranges.find(([s, e]) => s <= t + EDGE_SLACK_SEC && e > t);
  const edge = here ? here[1] : t;
  if (
    edge >= duration ||
    (edge >= duration - EDGE_SLACK_SEC && hasFinalFragment(layout, ranges))
  )
    return null;
  if (here && edge - t >= opts.lookaheadSec) return null;

  let first: number;
  if (here) {
    first = starts.findIndex((s) => s >= edge - EDGE_SLACK_SEC);
    if (first < 0) return null;
  } else {
    // The fragment containing the playhead.
    first = 0;
    for (let i = 0; i < n; i++) if (starts[i] <= t + 1e-6) first = i;
  }

  // Stop before audio that is already buffered further on.
  const nextRange = ranges.find(([s]) => s > edge + EDGE_SLACK_SEC);
  const budget = here ? opts.chunkBytes : opts.startBytes;
  const horizon = t + opts.lookaheadSec;
  const byteAt = (i: number) => (i < n ? offsets[i] : mediaEnd);
  let end = first + 1;
  while (
    end < n &&
    byteAt(end + 1) - offsets[first] <= budget &&
    starts[end] < horizon &&
    !(nextRange && starts[end] >= nextRange[0] - EDGE_SLACK_SEC)
  ) {
    end++;
  }
  return { first, end, start: offsets[first], endByte: byteAt(end) - 1 };
}

export interface EvictionOptions {
  /** Keep this much behind the playhead (a quick rewind stays instant). */
  behindSec: number;
  /** Drop buffered islands starting further than this ahead. */
  aheadSec: number;
}

/** Time ranges to remove from the buffer. */
export function planEviction(
  buffered: Array<[number, number]>,
  t: number,
  opts: EvictionOptions,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const cut = t - opts.behindSec;
  for (const [s, e] of merged(buffered)) {
    if (s > t + opts.aheadSec) out.push([s, e]);
    else if (s < cut) out.push([s, Math.min(e, cut)]);
  }
  return out;
}

/** The episode's length in seconds, to declare to the element before any
 *  audio is fetched: the `sidx` total when the file has one (exact), else the
 *  library's figure, else the last fragment's start plus a typical fragment. */
export function streamDuration(
  index: FragmentIndex,
  sidx: { ticks: number; timescale: number } | null,
  knownDurationMs: number,
): number {
  if (sidx && sidx.timescale > 0 && sidx.ticks > 0)
    return sidx.ticks / sidx.timescale;
  const { entries, timescale } = index;
  const lastStart = entries.length
    ? entries[entries.length - 1].timeTicks / timescale
    : 0;
  if (knownDurationMs / 1000 > lastStart) return knownDurationMs / 1000;
  const gaps = entries
    .slice(1)
    .map((e, i) => (e.timeTicks - entries[i].timeTicks) / timescale)
    .sort((a, b) => a - b);
  return lastStart + (gaps.length ? gaps[Math.floor(gaps.length / 2)] : 2);
}

/**
 * Byte budget for the next request, from how much audio is already buffered
 * ahead of the playhead. A big request must arrive WHOLE before any of it
 * plays, so with only a fragment in hand it would stall playback on a slow
 * link (measured: 256 KB at 40 KB/s = 6 s of silence after a seek). Small
 * first, then larger once there is a cushion, to keep request counts low.
 */
export function chunkBudget(aheadSec: number): number {
  if (aheadSec < 10) return 64 * 1024;
  if (aheadSec < 30) return 128 * 1024;
  return 256 * 1024;
}
