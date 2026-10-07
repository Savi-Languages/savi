// Shared bin/axis maths for the frequency-rank histograms (the words tab's
// coverage bands and the show simulation's predicted gains).
//
// Both charts make the same claim — "here is where on the frequency curve
// these words sit" — so they must share an axis convention: bins tile the
// rank range without gaps, and ticks fall on bin EDGES rather than under bar
// centres. That is the difference between a histogram and a bar chart of
// categories, and it is the part that is easy to get subtly wrong, so it
// lives here with tests rather than being written twice.

/** Ranks per frequency band — the cloud's banding, mirrored. */
export const BAND_SIZE = 1000;

export interface RankBin {
  /** 1-based band number, as the cloud numbers them. */
  band: number;
  /** Inclusive-exclusive rank range: band 1 is [0, 1000). */
  startRank: number;
  endRank: number;
  /** Human range, 1-based: "1–1000". */
  label: string;
  count: number;
}

/**
 * Band tallies → contiguous bins, gaps filled with zeros, anchored at band 1.
 *
 * The cloud tallies gains into a map keyed by band, so a band with no gains
 * is simply ABSENT from the payload. Feeding that to a histogram would slide
 * bars into the wrong slots, since a bar's position comes from its index once
 * the axis is categorical — and even on a numeric axis a missing bin leaves a
 * hole the eye reads as "no data" rather than "none here". Anchoring at band
 * 1 (rather than the lowest present band) keeps two shows comparable: one
 * that teaches common words must look different from one that only teaches
 * rare ones.
 */
export function densifyBands(
  bands: readonly { band: number; count: number }[],
): RankBin[] {
  const tallies = new Map<number, number>();
  for (const { band, count } of bands) {
    // defensive: never a real band
    if (!Number.isFinite(band) || band < 1) continue;
    tallies.set(band, (tallies.get(band) ?? 0) + count);
  }
  if (tallies.size === 0) return [];

  const highest = Math.max(...tallies.keys());
  const bins: RankBin[] = [];
  for (let band = 1; band <= highest; band++) {
    const startRank = (band - 1) * BAND_SIZE;
    bins.push({
      band,
      startRank,
      endRank: band * BAND_SIZE,
      label: `${startRank + 1}–${band * BAND_SIZE}`,
      count: tallies.get(band) ?? 0,
    });
  }
  return bins;
}

/**
 * The numeric x-axis for a set of bins: the full rank span, ticked at bin
 * edges and thinned so labels never collide on a narrow viewport (every edge
 * at ~6 bins, every other at ~12, and so on). The first and last edge are
 * always kept — they are the axis's actual extent.
 */
export function histogramAxis(
  bins: readonly { startRank: number; endRank: number }[],
  maxTicks = 6,
): { domain: [number, number]; ticks: number[] } {
  if (bins.length === 0) return { domain: [0, 1], ticks: [0, 1] };
  const lo = bins[0].startRank;
  const hi = bins[bins.length - 1].endRank;
  const stride = Math.max(1, Math.ceil(bins.length / maxTicks));
  const ticks: number[] = [];
  for (let i = 0; i < bins.length; i += stride) ticks.push(bins[i].startRank);
  if (ticks[ticks.length - 1] !== hi) ticks.push(hi);
  return { domain: [lo, hi], ticks };
}
