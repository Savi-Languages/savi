import { expect, type Locator } from "@playwright/test";

export async function waitForAudioProgress(audio: Locator, start = 0) {
  // A decoder can emit `playing` before the device clock starts advancing.
  // Measure the sentence-boundary deadline after samples actually play.
  await expect
    .poll(
      () => audio.evaluate((element: HTMLAudioElement) => element.currentTime),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(start + 0.01);
}
