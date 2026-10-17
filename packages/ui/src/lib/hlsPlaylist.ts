// An HLS playlist over a single fragmented MP4 — for Apple WebKit.
//
// Safari and every iPhone browser play a fragmented MP4 through `<audio src>`
// only after downloading ALL of it: AVFoundation ignores both the trailing
// `mfra` index and the up-front `sidx` (0.76.5). A 30-minute episode on a slow
// phone connection never even reports its duration. What WebKit does stream
// natively is HLS, and Apple's own "single file, byte ranges" layout fits our
// files exactly: the playlist names the init segment and each run of
// fragments by byte range inside the SAME file, so nothing is converted or
// stored twice. WebKit then knows the full duration from the playlist and
// fetches only the fragments around wherever playback is.
//
// Built from the trailing `mfra`, which every fragmented episode has — old and
// new — so it works before the index migration reaches a file. Pure: bytes in,
// text out; the service worker does the fetching (sw.ts → /drive-hls/).

import type { FragmentIndex } from "./mp4Index";

export interface HlsPlaylistInput {
  /** End of the init segment (`initSegmentEnd`): `ftyp` + `moov`. */
  initEnd: number;
  /** Fragment start times and `moof` offsets, from `parseMfra`. */
  index: FragmentIndex;
  /** Where the media stops: the start of the trailing `mfra`. */
  mediaEnd: number;
  /** The episode's total length in `index.timescale` ticks — from the `sidx`,
   *  or the library's known duration. `null`: the last segment is estimated
   *  from the typical fragment. */
  totalTicks: number | null;
  /** The URL every byte range is requested from (the file itself). */
  segmentUri: string;
  /** Group fragments into segments of about this many seconds. Apple's
   *  guidance is 6 s; our fragments are 2 s. */
  targetSegmentSec?: number;
}

/** The playlist text, or `null` when the inputs can't describe the file. */
export function buildHlsPlaylist(input: HlsPlaylistInput): string | null {
  const { initEnd, index, mediaEnd, segmentUri } = input;
  const { entries, timescale } = index;
  const target = input.targetSegmentSec ?? 6;
  if (!entries.length || timescale <= 0 || entries[0].moofOffset < initEnd) return null;
  if (mediaEnd <= entries[entries.length - 1].moofOffset) return null;

  // Where the media ends in time: the declared total, else the last start plus
  // a typical (median) fragment.
  let endTicks = input.totalTicks;
  const lastStart = entries[entries.length - 1].timeTicks;
  if (endTicks === null || endTicks <= lastStart) {
    const gaps = entries.slice(1).map((e, i) => e.timeTicks - entries[i].timeTicks).sort((a, b) => a - b);
    endTicks = lastStart + (gaps.length ? gaps[Math.floor(gaps.length / 2)] : timescale * 2);
  }

  const segs: { at: number; len: number; dur: number }[] = [];
  let first = 0;
  while (first < entries.length) {
    let next = first + 1;
    while (next < entries.length && (entries[next].timeTicks - entries[first].timeTicks) / timescale < target) next++;
    const endOffset = next < entries.length ? entries[next].moofOffset : mediaEnd;
    const endTime = next < entries.length ? entries[next].timeTicks : endTicks;
    segs.push({
      at: entries[first].moofOffset,
      len: endOffset - entries[first].moofOffset,
      dur: (endTime - entries[first].timeTicks) / timescale,
    });
    first = next;
  }
  if (segs.some((s) => s.len <= 0 || s.dur <= 0)) return null;

  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${Math.max(1, ...segs.map((s) => Math.round(s.dur)))}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    `#EXT-X-MAP:URI="${segmentUri}",BYTERANGE="${initEnd}@0"`,
  ];
  for (const s of segs) {
    lines.push(`#EXTINF:${s.dur.toFixed(6)},`, `#EXT-X-BYTERANGE:${s.len}@${s.at}`, segmentUri);
  }
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}
