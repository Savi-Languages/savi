import { test, expect } from "vitest";
import { captureCoverage } from "./captureCoverage";
function take(
  takeId: string,
  coveredRanges: [number, number][],
  enabled = true,
) {
  return { takeId, createdAtMs: 0, durationMs: 42, enabled, coveredRanges };
}
test("priority applies only where a capture has audio", () => {
  const a = take("a", [[0, 34]]),
    b = take("b", [[22, 42]]);
  expect(captureCoverage([a, b], 42).map((s) => s.end)).toEqual([34, 42]);
  expect(captureCoverage([b, a], 42).map((s) => s.end)).toEqual([22, 42]);
});
test("holes, disabled takes and adjacent ranges", () => {
  const a = take("a", [
    [-2, 5],
    [5, 9],
    [15, 44],
  ]);
  expect(captureCoverage([take("b", [[0, 42]], false), a], 42)).toEqual([
    { start: 0, end: 9, id: "a" },
    { start: 9, end: 15, id: null },
    { start: 15, end: 42, id: "a" },
  ]);
  expect(captureCoverage([], 0)).toEqual([]);
});
