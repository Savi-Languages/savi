import { test, expect } from "@playwright/test";
import { openBookImport } from "../openBookImport";

test("one public embed hands off or studies the chosen cue", async ({
  page,
  context,
}, info) => {
  const frames: string[] = [];
  const browser: string[] = [];
  const unexpected: string[] = [];
  const id = "Example_Q-A";
  const watch = "https://www.youtube.com/watch?v=" + id + "&t=3s";
  const player =
    "https://www.youtube-nocookie.com/embed/" + id + "?playsinline=1&start=3";
  await context.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    if (url.href === player) {
      frames.push(url.href);
      if (frames.length === 1) return route.abort("blockedbyclient");
      return route.fulfill({
        contentType: "text/html",
        body:
          frames.length === 2
            ? "<p>Protected. Sign in.</p>"
            : "<p>Rain at the station</p>",
      });
    }
    if (url.href === watch) {
      browser.push(url.href);
      return route.fulfill({
        contentType: "text/html",
        body: "<p>Browser handoff</p>",
      });
    }
    unexpected.push(url.origin);
    return route.abort();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?youtube");
  await openBookImport(page);
  await page
    .getByLabel("Text or aligned transcript", { exact: true })
    .setInputFiles({
      name: "rain.vtt",
      mimeType: "text/vtt",
      buffer: Buffer.from("WEBVTT\n\n00:03.000 --> 00:05.000\n雨が止んだ。\n"),
    });
  await page.getByLabel("Title", { exact: true }).fill("Rain at the station");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Add to my library").click();
  const frame = page.getByTitle("YouTube video");
  const body = page
    .frameLocator('iframe[title="YouTube video"]')
    .locator("body");
  const handoff = page.getByRole("link", { name: "Open in browser" });
  const start = async (prior: number) => {
    await button("YouTube preview").press("Enter");
    const input = page.getByLabel("Public YouTube link");
    await expect(input).toHaveValue("");
    await input.fill("https://example.test/stream?private=1");
    const allow = button("Allow this video once");
    await expect(allow).toBeDisabled();
    await expect(handoff).toHaveCount(0);
    await input.fill("https://youtu.be/" + id);
    await expect(handoff).toHaveAttribute("href", watch);
    await expect(frame).toHaveCount(0);
    expect(frames).toHaveLength(prior);
    await allow.click();
    await expect.poll(() => frames.length).toBe(prior + 1);
    await expect(handoff).toHaveAttribute("rel", "noopener noreferrer");
  };

  await start(0);
  await button("Turn off and close").click();
  await expect(frame).toHaveCount(0);
  expect(browser).toEqual([]);
  await start(1);
  await expect(body).toHaveText("Protected. Sign in.");
  const opened = context.waitForEvent("page");
  await handoff.click();
  const tab = await opened;
  await expect(tab.locator("body")).toHaveText("Browser handoff");
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  await tab.close();
  await page.bringToFront();
  await expect(frame).toHaveCount(0);
  expect(browser).toEqual([watch]);
  const line = page.locator('[data-sentence="0"]');
  await expect(line).not.toHaveAttribute("data-bookmarked", "true");

  await start(2);
  await expect(body).toHaveText("Rain at the station");
  expect(
    await body.evaluate(() => {
      try {
        return !!window.parent.document;
      } catch {
        return false;
      }
    }),
  ).toBe(false);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.coast = theme;
    }, theme);
    const box = await frame.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(200);
    expect(box!.height).toBeGreaterThanOrEqual(200);
    await page.screenshot({
      path: info.outputPath("youtube-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await button("Close video and study this line").click();
  await expect(frame).toHaveCount(0);
  await button("Save passage").click();
  await expect(button("Remove saved passage")).toBeVisible();
  await button("Close Passage 1").click();
  await expect(line).toHaveAttribute("data-bookmarked", "true");
  expect(frames).toEqual([player, player, player]);
  expect(browser).toEqual([watch]);
  expect(unexpected).toEqual([]);
});
