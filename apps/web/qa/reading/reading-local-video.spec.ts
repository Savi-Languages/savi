import { test, expect } from "@playwright/test";
import { openBookImport } from "../openBookImport";
import { rainInPassage } from "../readingLookups";
import { compareExtensionSave } from "./compareExtensionSave";

test("a local video returns to the second saved cue in the reader", async ({
  page,
  browser,
}, info) => {
  test.slow();
  // Only this blank, offline context is recorded. Playwright produces a
  // seekable WebM without a camera, a site login or committed media.
  const size = { width: 320, height: 180 };
  const fixture = await browser.newContext({
    viewport: size,
    offline: true,
    recordVideo: { dir: info.outputPath("clip"), size },
  });
  const scene = await fixture.newPage();
  const recording = scene.video()!;
  try {
    await scene.setContent(`
      <style>
        body {background:#16465a;display:grid;place-items:center;margin:0;
          height:100vh;font:32px sans-serif;color:white}
      </style>
      <div>Rain</div>
    `);
    await scene.evaluate(async () => {
      await document.body.animate(
        [{ backgroundColor: "#16465a" }, { backgroundColor: "#176448" }],
        { duration: 5500, fill: "forwards" },
      ).finished;
    });
  } finally {
    await fixture.close();
  }
  const path = await recording.path();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.addEventListener(
      "error",
      (event) => {
        const v = event.target;
        if (v instanceof HTMLVideoElement && v.error)
          document.body.dataset.videoError =
            v.error.code + " " + v.error.message;
      },
      true,
    );
  });
  const external: string[] = [];
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.goto("/qa/reading.html");
  await openBookImport(page);
  // One source for the reader's VTT file and the peer's native text track.
  const cues = [
    { start: 0, end: 2, text: "雨が止んだ。" },
    { start: 3, end: 5, text: "雨が止んだ。" },
  ];
  const timestamp = (s: number) => "00:" + String(s).padStart(2, "0") + ".000";
  const transcript =
    "WEBVTT\n\n" +
    cues
      .map(({ start, end, text }) =>
        [timestamp(start) + " --> " + timestamp(end), text, ""].join("\n"),
      )
      .join("\n");
  await page
    .getByLabel("Text or aligned transcript", { exact: true })
    .setInputFiles({
      name: "rain.vtt",
      mimeType: "text/vtt",
      buffer: Buffer.from(transcript),
    });
  await page.getByLabel("Title", { exact: true }).fill("Rain at the station");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Add to my library").click();
  const picker = page.getByLabel("Choose video", { exact: true });
  await expect(picker).toHaveCount(1);
  await picker.setInputFiles({
    name: "bad.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("#EXTM3U\nhttps://invalid.example/missing"),
  });
  await expect(page.getByText(/Choose a playable MP4/)).toBeVisible();
  await picker.setInputFiles(path);
  const video = page.locator(".reading-local-video video");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const v = document.querySelector("video");
          return (
            document.body.dataset.videoError ||
            !!(
              v &&
              v.videoWidth &&
              Number.isFinite(v.duration) &&
              v.duration >= 5 &&
              v.seekable.length &&
              v.seekable.end(0) >= 3
            )
          );
        }),
      { timeout: 12000 },
    )
    .toBe(true);
  await expect(video).toBeVisible();
  await expect(video).toHaveJSProperty("paused", true);
  await expect(page.locator(".reading-audio-bar audio")).toHaveCount(0);
  const clock = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const second = page.locator('[data-sentence="1"]');
  await button("Play passage 2").click();
  await expect
    .poll(() =>
      video.evaluate(
        (v: HTMLVideoElement) =>
          !v.paused && !v.seeking && v.currentTime > 3 && v.currentTime < 5,
      ),
    )
    .toBe(true);
  await expect(second).toHaveAttribute("aria-current", "true");
  await second.getByRole("button", rainInPassage).click();
  await expect(
    page.getByRole("dialog", { name: "雨", exact: true }),
  ).toBeVisible();
  await expect(video).toHaveJSProperty("paused", true);
  await button("Close 雨").click();
  await button("Open passage 2").click();
  const save = button("Save passage");
  await expect(save).toBeEnabled();
  const start = performance.now();
  await save.click();
  const passage = page.getByRole("dialog", { name: "Passage 2" });
  await expect(
    passage.getByRole("button", { name: "Remove saved passage" }),
  ).toBeVisible();
  const readerMs = Math.round(performance.now() - start);
  await button("Close Passage 2").click();
  await expect(second).toHaveAttribute("data-bookmarked", "true");
  await button("Play passage 1").click();
  await expect.poll(clock).toBeLessThan(2);
  await button("Book options").click();
  await button("Book contents").click();
  const contents = page.getByRole("dialog", { name: "Book contents" });
  await contents.getByRole("button", { name: "Saved", exact: true }).click();
  await contents.getByRole("button", { name: /^Passage 2.*雨/ }).click();
  await expect(video).toHaveJSProperty("paused", true);
  await expect
    .poll(() =>
      video.evaluate((v: HTMLVideoElement) =>
        v.paused && !v.seeking && v.readyState >= 2 ? v.currentTime : -1,
      ),
    )
    .toBeCloseTo(3, 1);
  await expect(second).toHaveAttribute("aria-current", "true");
  for (const theme of ["light", "dark"]) {
    await expect(page.locator(".reading-notice")).toHaveCount(0);
    await page.evaluate((theme) => {
      document.documentElement.dataset.coast = theme;
    }, theme);
    await page.screenshot({
      path: info.outputPath("local-video-" + theme + ".png"),
      animations: "disabled",
    });
    await expect(video).toBeInViewport();
    await expect(button("Close video")).toBeInViewport();
    await expect(page.getByLabel("Video position")).toBeInViewport();
    expect(
      await page
        .locator(".reading-reader")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  const overflow = await button("Close video").evaluate((el) => {
    const label = el.textContent;
    try {
      el.textContent = "Close this video and keep reading the transcript";
      const bounds = el.getBoundingClientRect();
      const panel = el.parentElement!.getBoundingClientRect();
      return Math.max(
        el.scrollWidth - el.clientWidth,
        bounds.bottom - panel.bottom,
        panel.left - bounds.left,
      );
    } finally {
      el.textContent = label;
    }
  });
  expect(overflow).toBeLessThanOrEqual(1);
  await button("Close video").press("Enter");
  await expect(video).toHaveCount(0);
  await expect(second).toHaveAttribute("data-bookmarked", "true");
  await expect(picker).toHaveCount(1);
  expect(external).toEqual([]);
  await test.step("Compare saves on the same local cue", async () => {
    const panelMs = await compareExtensionSave(page, path, cues);
    const measurement = {
      profile: info.project.name,
      source: "synthetic-webm",
      cueMs: 3000,
      readerMs,
      panelMs,
    };
    console.log("SV78_SYNTHETIC_SAVE", JSON.stringify(measurement));
    await info.attach("synthetic-save.json", {
      contentType: "application/json",
      body: JSON.stringify(measurement),
    });
  });
});
