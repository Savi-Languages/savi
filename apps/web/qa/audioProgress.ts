import { expect, type Locator } from "@playwright/test";

// WebKit can pause before finishing a correction seek. Natural EOF must
// never count as a deliberate sentence stop.
export function stoppedAt(e: HTMLAudioElement, end: number) {
  return (
    e.paused &&
    !e.ended &&
    !e.seeking &&
    e.readyState >= 2 &&
    Math.abs(e.currentTime - end) < 0.3
  );
}

export async function waitForAudioProgress(
  audio: Locator,
  start = 0,
  end = Infinity,
) {
  // A decoder can emit `playing` before the device clock starts advancing.
  // Measure the sentence-boundary deadline after samples actually play.
  let lastSample: unknown;
  try {
    await expect
      .poll(
        async () => {
          const sample = await audio.evaluate((e: HTMLAudioElement) => {
            const ranges = e.buffered;
            return {
              currentTime: e.currentTime,
              duration: e.duration,
              paused: e.paused,
              ended: e.ended,
              seeking: e.seeking,
              readyState: e.readyState,
              error: e.error?.code,
              buffered: Array.from({ length: ranges.length }, (_, i) => [
                ranges.start(i),
                ranges.end(i),
              ]),
            };
          });
          lastSample = sample;
          // During a backwards seek the old clock can still be far ahead.
          // Count progress only after the new cue has actually loaded.
          if (
            sample.seeking ||
            sample.readyState < 2 ||
            sample.currentTime > end
          )
            return start;
          return sample.currentTime;
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(start + 0.01);
  } catch (error) {
    console.error("Last audio sample", lastSample);
    throw error;
  }
}
