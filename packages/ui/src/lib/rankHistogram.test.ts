import { describe, expect, it } from "vitest";
import { BAND_SIZE, densifyBands, histogramAxis } from "./rankHistogram";

describe("densifyBands", () => {
  it("turns 1-based band numbers into rank ranges", () => {
    const bins = densifyBands([{ band: 1, count: 5 }]);
    expect(bins).toEqual([
      { band: 1, startRank: 0, endRank: 1000, label: "1–1000", count: 5 },
    ]);
  });

  // The cloud tallies gains into a BTreeMap keyed by band, so bands with no
  // gains are ABSENT from the payload. A histogram's bins must tile the axis
  // without holes, so the gaps come back as zeros — otherwise band 7's bar
  // would silently slide into band 4's slot.
  it("fills gaps between present bands with zero-count bins", () => {
    const bins = densifyBands([
      { band: 4, count: 2 },
      { band: 1, count: 7 },
    ]);
    expect(bins.map((b) => b.band)).toEqual([1, 2, 3, 4]);
    expect(bins.map((b) => b.count)).toEqual([7, 0, 0, 2]);
    expect(bins[3]).toMatchObject({
      startRank: 3000,
      endRank: 4000,
      label: "3001–4000",
    });
  });

  // Always anchored at rank 0, even when the lowest gain is far out: a show
  // that teaches nothing common should LOOK different from one that does, and
  // two shows are only comparable on a shared axis.
  it("anchors at band 1 even when the lowest gain is higher", () => {
    const bins = densifyBands([{ band: 3, count: 1 }]);
    expect(bins.map((b) => b.band)).toEqual([1, 2, 3]);
    expect(bins[0].count).toBe(0);
  });

  it("is empty for no bands, and ignores non-positive band numbers", () => {
    expect(densifyBands([])).toEqual([]);
    expect(densifyBands([{ band: 0, count: 4 }])).toEqual([]);
    expect(densifyBands([{ band: -2, count: 4 }])).toEqual([]);
  });

  it("sums duplicate band entries rather than dropping one", () => {
    expect(
      densifyBands([
        { band: 2, count: 3 },
        { band: 2, count: 4 },
      ])[1].count,
    ).toBe(7);
  });

  it("agrees with BAND_SIZE", () => {
    expect(densifyBands([{ band: 2, count: 0 }])[1].startRank).toBe(BAND_SIZE);
  });
});

describe("histogramAxis", () => {
  const bins = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      startRank: i * 1000,
      endRank: (i + 1) * 1000,
    }));

  it(
    "spans the full rank range and ticks " +
      "every bin edge when there are few",
    () => {
      const { domain, ticks } = histogramAxis(bins(4));
      expect(domain).toEqual([0, 4000]);
      expect(ticks).toEqual([0, 1000, 2000, 3000, 4000]);
    },
  );

  // Ticks are EDGES, not bar centres — that is what makes it read as a
  // continuous axis rather than four labelled columns.
  it("thins ticks on many bins but always keeps the last edge", () => {
    const { domain, ticks } = histogramAxis(bins(12));
    expect(domain).toEqual([0, 12000]);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(12000);
    expect(ticks.length).toBeLessThanOrEqual(8);
    // Every tick is a real bin edge.
    for (const t of ticks) expect(t % 1000).toBe(0);
  });

  it("degrades to a unit domain when there are no bins", () => {
    expect(histogramAxis([])).toEqual({ domain: [0, 1], ticks: [0, 1] });
  });
});
