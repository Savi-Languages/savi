import { useEffect, useState } from "react";

/**
 * Asymptotic fake-progress curve for an operation with no real progress
 * events. The daemon's take-stitch / recap build is a single blocking request
 * — there's no channel to read true progress from — so we show a plausible bar
 * that approaches but never reaches `cap`; the caller's busy flag dropping is
 * what represents 100%. `1 - e^(-t/τ)` with τ = `expectedMs`, so it reaches
 * ~63% of `cap` at `expectedMs` and keeps creeping after.
 */
export function fakeProgress(
  elapsedMs: number,
  expectedMs: number,
  cap = 0.95,
): number {
  if (elapsedMs <= 0) return 0;
  const tau = Math.max(1, expectedMs);
  const v = (1 - Math.exp(-elapsedMs / tau)) * cap;
  return Math.min(cap, Math.max(0, v));
}

/**
 * Animate a 0→~`cap` progress value while `active`, resetting to 0 when idle.
 * The bar is meant to be shown only while `active` (busy); the operation
 * finishing is the implicit 100%.
 */
export function useFakeProgress(active: boolean, expectedMs = 8000): number {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!active) {
      setProgress(0);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const loop = () => {
      setProgress(fakeProgress(performance.now() - start, expectedMs));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, expectedMs]);
  return progress;
}
