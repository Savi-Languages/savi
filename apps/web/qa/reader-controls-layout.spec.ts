import { expect, test } from "@playwright/test";

test("reader controls align and passage actions match the mode", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  const second = button("Play passage 2");
  await page.waitForFunction(
    () =>
      (document.querySelector("audio")?.readyState ?? 0) >=
      HTMLMediaElement.HAVE_CURRENT_DATA,
  );
  await second.click();
  await expect(button("Pause")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      page
        .locator("audio")
        .evaluate((audio: HTMLAudioElement) => audio.currentTime),
    )
    .toBeGreaterThanOrEqual(3);
  await button("Pause").click();
  const play = (await button("Play").boundingBox())!;
  const seek = (await page.getByLabel("Audio position").boundingBox())!;
  const options = (await button("Playback options").boundingBox())!;
  expect(play.width).toBeGreaterThanOrEqual(48);
  expect(seek.width).toBeGreaterThan(options.width);
  expect(seek.x).toBeGreaterThanOrEqual(play.x + play.width);
  expect(seek.x + seek.width).toBeLessThanOrEqual(options.x);
  await button("Playback options").click();
  const label = page
    .locator("label")
    .filter({ hasText: "Pause after each passage" });
  const check = (await label.getByRole("checkbox").boundingBox())!;
  const text = (await label.locator("span").boundingBox())!;
  expect(check.x + check.width).toBeLessThan(text.x);
  expect(check.y + check.height / 2).toBeGreaterThanOrEqual(text.y);
  expect(check.y + check.height / 2).toBeLessThanOrEqual(text.y + text.height);
  await button("Close Playback options").click();
  await button("Book contents").click();
  const input = (await page.getByLabel("Go to passage").boundingBox())!;
  const go = (await button("Go").boundingBox())!;
  expect(Math.abs(input.y - go.y)).toBeLessThan(2);
  expect(input.x + input.width).toBeLessThan(go.x);
  await button("Close Book contents").click();
  await button("Read").click();
  const slider = page.getByLabel("Audio position");
  const labels = page.locator(".reader-timeline span").first();
  const box = (await slider.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThanOrEqual(
    (await labels.boundingBox())!.y + 1,
  );
  await button("Open passage 2").click();
  await expect(page.getByRole("dialog", { name: "Passage 2" })).toBeVisible();
});

test("Read marks the spoken cue and holds it at the pause boundary", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/qa/reading.html?wordDialog=reading");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Read").click();
  await page.waitForFunction(
    () =>
      (document.querySelector("audio")?.readyState ?? 0) >=
      HTMLMediaElement.HAVE_CURRENT_DATA,
  );
  await button("Playback options").click();
  await page.getByLabel("Playback speed").selectOption("0.5");
  await page.getByLabel("Pause after each passage").check();
  await button("Close Playback options").click();
  const current = page.locator('.reading-passage[aria-current="true"]');
  // Record transient on-screen states in the browser, even on slow devices
  // where a short cue can finish between two automation round trips.
  const observed = await page.evaluateHandle(() => {
    const seen = new Set<number>();
    const observer = new MutationObserver(() => {
      const el = document.querySelector<HTMLElement>(
        ".reading-passage[data-playing]",
      );
      if (
        el &&
        el.ariaCurrent === "true" &&
        getComputedStyle(el).boxShadow !== "none"
      )
        seen.add(Number(el.dataset.sentence));
      if (seen.has(1) && seen.has(2)) observer.disconnect();
    });
    observer.observe(document.querySelector(".reading-paper")!, {
      subtree: true,
      attributes: true,
    });
    return seen;
  });
  await button("Play").click();
  await expect(button("Continue to next sentence")).toBeVisible({
    timeout: 20000,
  });
  await expect(current).toHaveAttribute("data-sentence", "1");
  await expect(current).not.toHaveAttribute("data-playing", "true");
  await button("Continue to next sentence").click();
  await expect
    .poll(() => observed.evaluate((seen) => [...seen]))
    .toEqual([1, 2]);
  await expect(button("Continue audio")).toBeVisible({ timeout: 20000 });
  await expect(current).toHaveAttribute("data-sentence", "2");
});
