import { expect, it } from "vitest";
import { recapCues } from "./recapPlan";
import type { Sidecar, SynthesisReport } from "./types";
const report = {
  wordBox: [{ lemma: "灯台", lineIndexes: [2] }],
  new: [{ lemma: "鏡", lineIndexes: [4] }],
} as SynthesisReport;
const sidecar = {
  lines: [
    { index: 2, startMs: 3000, endMs: 4500 },
    { index: 4, startMs: 9000, endMs: 10500 },
  ],
} as Sidecar;
it("uses repeated clips and pauses in the returned word order", () => {
  expect(recapCues(["鏡", "灯台"], report, sidecar).map((c) => c.at)).toEqual([
    0, 4300,
  ]);
});
it("never guesses timestamps after missing or invalid lines", () => {
  expect(
    recapCues(["鏡", "海", "灯台"], report, sidecar).map((c) => c.at),
  ).toEqual([0, null, null]);
  const broken = {
    ...sidecar,
    lines: sidecar.lines.map((l) => ({ ...l, endMs: l.startMs })),
  };
  expect(recapCues(["鏡", "灯台"], report, broken).map((c) => c.at)).toEqual([
    null,
    null,
  ]);
});
