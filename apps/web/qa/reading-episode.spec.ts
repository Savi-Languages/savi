import { test, expect } from "@playwright/test";
import { openReadingImport } from "./openReadingImport";
import fs from "node:fs";
import path from "node:path";

// Private episode media is supplied locally, never bundled into the repository.
const audioFile = process.env.SAVI_READING_EPISODE_AUDIO;
const transcriptFile = process.env.SAVI_READING_EPISODE_TRANSCRIPT;

test(
  "episode example contains decoded sound and pauses at its sentence " +
    "boundary",
  async ({ page }) => {
    test.skip(
      !audioFile || !transcriptFile,
      "Provide local episode audio and aligned JSON",
    );
    const transcript = JSON.parse(
      fs.readFileSync(path.resolve(transcriptFile!), "utf8"),
    );
    const first = transcript.sentences[0];
    await page.routeWebSocket(
      (url) => url.hostname === "127.0.0.1",
      (ws) => ws.close(),
    );
    await page.goto("/qa/reading.html");
    await openReadingImport(page);
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles(path.resolve(transcriptFile!));
    await page
      .getByLabel("Audiobook", { exact: true })
      .setInputFiles(path.resolve(audioFile!));
    await page
      .getByRole("button", { name: "Add to my library", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: transcript.title, exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.readyState),
      )
      .toBeGreaterThanOrEqual(2);

    // A valid duration and advancing currentTime also occur for digital
    // silence. Decode the file the reader actually loaded and measure its PCM
    // signal.
    const signal = await page
      .locator("audio")
      .evaluate(async (a: HTMLAudioElement) => {
        const context = new AudioContext();
        try {
          const data = await (await fetch(a.currentSrc)).arrayBuffer();
          const decoded = await context.decodeAudioData(data);
          let peak = 0;
          let sum = 0;
          let samples = 0;
          for (let c = 0; c < decoded.numberOfChannels; c++) {
            for (const value of decoded.getChannelData(c)) {
              peak = Math.max(peak, Math.abs(value));
              sum += value * value;
              samples++;
            }
          }
          return {
            peak,
            rms: Math.sqrt(sum / samples),
            duration: decoded.duration,
          };
        } finally {
          await context.close();
        }
      });
    expect(
      signal.peak,
      "Episode fixture is silent or too quiet for playback QA",
    ).toBeGreaterThan(0.01);
    expect(
      signal.rms,
      "Episode fixture must contain sustained audio, not just a click",
    ).toBeGreaterThan(0.001);
    expect(signal.duration * 1000).toBeGreaterThanOrEqual(first.endMs);

    await page
      .getByRole("button", { name: "Replay options", exact: true })
      .click();
    await page
      .getByRole("switch", { name: "Pause after each sentence", exact: true })
      .check();
    await page
      .getByRole("button", { name: "Close Replay options", exact: true })
      .click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(
        () =>
          page
            .locator("audio")
            .evaluate((a: HTMLAudioElement) => a.currentTime),
        { timeout: 10000 },
      )
      .toBeGreaterThan(first.startMs / 1000 + 0.1);
    await expect
      .poll(
        () => page.locator("audio").evaluate((a: HTMLAudioElement) => a.paused),
        { timeout: Math.max(10000, first.endMs - first.startMs + 5000) },
      )
      .toBe(true);
    const stoppedAt = await page
      .locator("audio")
      .evaluate((a: HTMLAudioElement) => a.currentTime);
    expect(Math.abs(stoppedAt - first.endMs / 1000)).toBeLessThan(0.15);
    await expect(
      page.getByRole("button", {
        name: "Continue to next sentence",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Study sentence", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Passage 1", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close Passage 1", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Continue to next sentence", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Study sentence", exact: true }),
    ).toBeVisible({ timeout: 10000 });
    await page
      .getByRole("button", { name: "Study sentence", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Passage 2", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close Passage 2", exact: true })
      .click();
    for (let i = 2; i < transcript.sentences.length; i++) {
      await page
        .getByRole("button", { name: "Continue to next sentence", exact: true })
        .click();
      await expect
        .poll(
          () =>
            page
              .locator("audio")
              .evaluate((a: HTMLAudioElement) => a.currentTime),
          { timeout: 10000 },
        )
        .toBeGreaterThanOrEqual(transcript.sentences[i].endMs / 1000 - 0.01);
      await expect(
        page.getByRole("group", { name: "Sentence study" }),
      ).toBeVisible();
    }
    // A recording can continue after the last cue, e.g. during credits.
    // Require the correct action for the supplied file in both cases.
    const audio = page.locator("audio");
    const durationMs = await audio.evaluate((a: HTMLAudioElement) =>
      Math.round(a.duration * 1000),
    );
    const lastEndMs = transcript.sentences.at(-1).endMs;
    const hasTail = durationMs > lastEndMs;
    const name = hasTail ? "Continue audio" : "Finish listening";
    await page.getByRole("button", { name, exact: true }).click();
    await expect(
      page.getByRole("group", { name: "Sentence study" }),
    ).toHaveCount(0);
    if (hasTail) {
      await expect
        .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
        .toBeGreaterThan(lastEndMs / 1000);
      if (durationMs - lastEndMs > 3000) {
        await page.getByRole("button", { name: "Pause", exact: true }).click();
      } else {
        await expect
          .poll(() => audio.evaluate((a: HTMLAudioElement) => a.ended))
          .toBe(true);
      }
    }
    expect(
      await page.locator("audio").evaluate((a: HTMLAudioElement) => a.paused),
    ).toBe(true);
  },
);
