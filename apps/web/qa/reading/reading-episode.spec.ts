import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Private episode media is supplied locally, never bundled into the repository.
const audioFile = process.env.SAVI_READING_EPISODE_AUDIO;
const transcriptFile = process.env.SAVI_READING_EPISODE_TRANSCRIPT;

// Some WebKit ports can play media without exposing a Web Audio decoder.
// Verify the exact bytes delivered to the player before decoding on the host.
function hostSignal(file: string, digest: string) {
  expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(
    digest,
  );
  const result = spawnSync(
    process.env.SAVI_QA_FFMPEG || "ffmpeg",
    [
      "-nostdin",
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-af",
      "astats=metadata=0:reset=0",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.error) throw result.error;
  expect(result.status, result.stderr).toBe(0);
  const overall = result.stderr.split("Overall").at(-1) ?? "";
  const peak = /Peak level dB: (-?[\d.]+|-inf)/.exec(overall);
  const rms = /RMS level dB: (-?[\d.]+|-inf)/.exec(overall);
  expect(peak).toBeTruthy();
  expect(rms).toBeTruthy();
  return {
    peak: 10 ** (Number(peak![1]) / 20),
    rms: 10 ** (Number(rms![1]) / 20),
  };
}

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
    await openBookImport(page);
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
    const decoded = await page
      .locator("audio")
      .evaluate(async (a: HTMLAudioElement) => {
        const data = await (await fetch(a.currentSrc)).arrayBuffer();
        if (typeof AudioContext === "undefined") {
          const hash = await crypto.subtle.digest("SHA-256", data);
          const digest = Array.from(new Uint8Array(hash), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          return { digest, duration: a.duration };
        }
        const context = new AudioContext();
        try {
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
    const signal = decoded.digest
      ? hostSignal(path.resolve(audioFile!), decoded.digest)
      : decoded;
    expect(
      signal.peak,
      "Episode fixture is silent or too quiet for playback QA",
    ).toBeGreaterThan(0.01);
    expect(
      signal.rms,
      "Episode fixture must contain sustained audio, not just a click",
    ).toBeGreaterThan(0.001);
    expect(decoded.duration * 1000).toBeGreaterThanOrEqual(first.endMs);

    await page.getByRole("button", { name: "Playback options" }).click();
    await page.getByLabel("Pause after each passage", { exact: true }).check();
    await page.getByRole("button", { name: "Close Playback options" }).click();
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
    await page
      .getByRole("button", { name: "Finish listening", exact: true })
      .click();
    await expect(
      page.getByRole("group", { name: "Sentence study" }),
    ).toHaveCount(0);
    expect(
      await page.locator("audio").evaluate((a: HTMLAudioElement) => a.paused),
    ).toBe(true);
  },
);
