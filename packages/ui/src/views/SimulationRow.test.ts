import { describe, expect, it } from "vitest";
import { knownPctClass, seasonLabel } from "./SimulationRow";

// SV-48: films carry seasonNumber: null (they have no season). The row used
// to render `S${sim.seasonNumber}` unconditionally, which produced a bare
// "Snull" chip for a movie simulation — this is the regression test for that.
describe("seasonLabel", () => {
  it("labels a TV season", () => {
    expect(seasonLabel(1)).toBe("S1");
    expect(seasonLabel(3)).toBe("S3");
  });

  it("labels a film (no season) rather than rendering null", () => {
    expect(seasonLabel(null)).toBe("Film");
  });
});

describe("knownPctClass", () => {
  it("flags below-threshold comprehension red", () => {
    expect(knownPctClass(0.5)).toBe("text-danger");
  });

  it("leaves comfortable comprehension unstyled", () => {
    expect(knownPctClass(0.9)).toBe("text-text");
  });
});
