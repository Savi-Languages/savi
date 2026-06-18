import { describe, expect, it } from "vitest";
import { fakeProgress } from "./fakeProgress";

describe("fakeProgress", () => {
  it("is 0 at t<=0 and increases monotonically", () => {
    expect(fakeProgress(0, 8000)).toBe(0);
    expect(fakeProgress(-5, 8000)).toBe(0);
    expect(fakeProgress(4000, 8000)).toBeGreaterThan(fakeProgress(1000, 8000));
  });

  it("reaches ~63% of the cap at expectedMs", () => {
    const v = fakeProgress(8000, 8000, 1);
    expect(v).toBeGreaterThan(0.6);
    expect(v).toBeLessThan(0.66);
  });

  it("approaches but never reaches the cap", () => {
    const v = fakeProgress(1e9, 8000, 0.95);
    expect(v).toBeLessThanOrEqual(0.95);
    expect(v).toBeGreaterThan(0.9);
  });
});
