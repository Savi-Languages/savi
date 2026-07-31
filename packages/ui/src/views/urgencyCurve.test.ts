import { describe, expect, it } from "vitest";
import { smooth } from "./UrgencyCurve";

describe("smooth", () => {
  it("keeps a cliff a cliff", () => {
    // The founder's real backlog: 240 words one bin from the end, 19 in the
    // last. At the old sigma (1.2) the drawn line between them was flat — the
    // smoothing had deleted the single most informative feature on the chart.
    const counts = [300, 240, 190, 150, 110, 80, 60, 50, 70, 120, 180, 240, 19];
    const out = smooth(counts);
    const last = out[out.length - 1];
    const prev = out[out.length - 2];

    expect(last).toBeLessThan(prev / 2);
    // …and it stays recognisably near its true value rather than being
    // dragged most of the way up to its neighbour.
    expect(last).toBeLessThan(60);
  });

  it("still flattens single-bin jitter", () => {
    // The reason smoothing exists at all: one spike in an otherwise flat run
    // should not read as a feature.
    const flat = [100, 100, 100, 300, 100, 100, 100];
    const out = smooth(flat);
    expect(out[3]).toBeLessThan(300);
    expect(out[3]).toBeGreaterThan(100);
    // Its neighbours lift a little, which is what "smoothed" means.
    expect(out[2]).toBeGreaterThan(100);
  });

  it("preserves the shape without inventing or destroying mass", () => {
    const counts = [0, 0, 50, 200, 50, 0, 0];
    const out = smooth(counts);
    // The peak stays the peak, and the empty ends stay near-empty.
    expect(Math.max(...out)).toBe(out[3]);
    expect(out[0]).toBeLessThan(5);
    expect(out[out.length - 1]).toBeLessThan(5);
  });

  it("handles degenerate input without NaN", () => {
    expect(smooth([])).toEqual([]);
    expect(smooth([7])).toEqual([7]);
    expect(smooth([0, 0, 0]).every((v) => v === 0)).toBe(true);
  });
});
