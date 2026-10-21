import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Today prewarms a short original clip and replays without another audio request", async ({ page }, info) => {
  // Includes generating a real AAC fixture and two complete playback cycles.
  test.setTimeout(60_000);
  const directory = mkdtempSync(join(tmpdir(), "savi-today-audio-"));
  const path = join(directory, "episode.m4a");
  let bytes: Buffer;
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=60",
      "-af", "volume=0.01", "-c:a", "aac", "-b:a", "96k", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "2000000", path]);
    bytes = readFileSync(path);
  } finally { rmSync(directory, { recursive: true, force: true }); }
  const requests: string[] = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost"].includes(url.hostname) ? route.continue() : route.abort();
  });
  await page.route("**/qa-fixture-audio", async route => {
    const range = route.request().headers().range ?? ""; requests.push(range);
    const match = range.match(/^bytes=(\d+)-(\d+)$/);
    if (!match) return route.fulfill({ body: bytes, contentType: "audio/mp4" });
    const start = Number(match[1]), end = Math.min(Number(match[2]), bytes.length-1);
    await route.fulfill({ status: 206, body: bytes.subarray(start,end+1), headers: {
      "Content-Type": "audio/mp4", "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Accept-Ranges": "bytes",
    } });
  });
  await page.goto("/qa/today.html?audio&listening");
  const supported = await page.evaluate(() => {
    const ctor = globalThis.MediaSource ?? (globalThis as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
    return !!ctor?.isTypeSupported('audio/mp4; codecs="mp4a.40.2"');
  });
  test.skip(!supported, "This browser has no AAC MediaSource; native/full-source fallback is covered separately.");
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await expect(page.getByText("2 prompts in this batch")).toBeVisible();
  await page.getByRole("button", { name: "Start review" }).click();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests.every(Boolean)).toBe(true);
  await expect(page.getByRole("button", { name: "Show answer" })).toBeDisabled();
  const start = Date.now();
  await page.getByRole("button", { name: "Play original audio" }).click();
  await expect(page.getByRole("button", { name: "Pause audio" })).toBeVisible();
  const firstMs = Date.now()-start;
  await expect(page.getByRole("button", { name: "Play original audio" })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole("button", { name: "Show answer" })).toBeEnabled();
  const replay = Date.now();
  await page.getByRole("button", { name: "Play original audio" }).click();
  await expect(page.getByRole("button", { name: "Pause audio" })).toBeVisible();
  const replayMs = Date.now()-replay;
  expect(requests).toHaveLength(3);
  await info.attach("audio-cost.json", { body: JSON.stringify({ firstMs, replayMs, requests, fullFileBytes: bytes.length }), contentType: "application/json" });
  await page.getByRole("button", { name: "Finish session" }).click();
  const calls = await page.evaluate(() => (window as unknown as { todayQaCalls: { method: string }[] }).todayQaCalls);
  expect(calls.some(c => c.method === "PUT")).toBe(false);
});
