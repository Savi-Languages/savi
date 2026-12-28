import { expect, test } from "@playwright/test";

test("one reader offers playback and study together", async ({
  page,
  browserName,
}) => {
  test.setTimeout(120_000);
  // Windows WebKit needs an HTTP clip that covers both timed passages.
  const httpAudio = process.platform === "win32" && browserName === "webkit";
  await page.goto("/qa/reading.html" + (httpAudio ? "?httpAudio=long" : ""));
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const modes = page.getByRole("group", { name: "Reading and listening" });
  await expect(
    modes.getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    modes.getByRole("button", { name: "Listen", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  const second = button("Play passage 2");
  const study = button("Open passage 2");
  await expect(study).toBeVisible();
  await page.waitForFunction(
    () =>
      (document.querySelector("audio")?.readyState ?? 0) >=
      HTMLMediaElement.HAVE_CURRENT_DATA,
  );
  await expect(second).toBeVisible();
  const playCue = (await second.boundingBox())!;
  const openStudy = (await study.boundingBox())!;
  expect(
    Math.min(playCue.width, playCue.height, openStudy.width, openStudy.height),
  ).toBeGreaterThanOrEqual(44);
  expect(playCue.x + playCue.width).toBeLessThan(openStudy.x);
  expect(playCue.y).toBe(openStudy.y);
  await expect(button("Open passage 3")).toBeVisible();
  await expect(button("Play passage 3")).toHaveCount(0);
  await expect(page.locator("audio")).toHaveJSProperty("paused", true);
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
  expect(text.x + text.width).toBeLessThan(check.x);
  expect(check.y + check.height / 2).toBeGreaterThanOrEqual(text.y);
  expect(check.y + check.height / 2).toBeLessThanOrEqual(text.y + text.height);
  await button("Close Playback options").click();
  await button("Book options").click();
  await button("Book contents").click();
  // Both controls move with the entering sheet. Measure one layout frame.
  await expect(button("Go")).toBeVisible();
  const [input, go] = await page.getByLabel("Go to passage").evaluate((el) => {
    const submit = el.closest("form")!.querySelector("button")!;
    return [el, submit].map((node) => node.getBoundingClientRect().toJSON());
  });
  expect(Math.abs(input.y - go.y)).toBeLessThan(2);
  expect(input.x + input.width).toBeLessThan(go.x);
  await button("Close Book contents").click();
  const slider = page.getByLabel("Audio position");
  const labels = page.locator(".reader-timeline span").first();
  const box = (await slider.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.y + box.height).toBeLessThanOrEqual(
    (await labels.boundingBox())!.y + 1,
  );
  await study.click();
  const passageSheet = page.getByRole("dialog", { name: "Passage 2" });
  await expect(passageSheet).toBeVisible();
  await passageSheet.getByRole("button", { name: "Save passage" }).click();
  await expect(
    passageSheet.getByRole("button", { name: "Remove saved passage" }),
  ).toHaveAttribute("aria-pressed", "true");
  await passageSheet.getByRole("button", { name: "Close Passage 2" }).click();
  await expect(page.locator('[data-sentence="1"]')).toHaveAttribute(
    "data-bookmarked",
    "true",
  );
  await expect(second).toBeVisible();
  await expect(study).toBeVisible();
});

test("following playback keeps a separate reading position", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const httpAudio = process.platform === "win32" && browserName === "webkit";
  await page.goto("/qa/reading.html" + (httpAudio ? "?httpAudio=long" : ""));
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.waitForFunction(
    () =>
      (document.querySelector("audio")?.readyState ?? 0) >=
      HTMLMediaElement.HAVE_CURRENT_DATA,
  );
  await button("Book options").click();
  await button("Book contents").click();
  const passage = page.getByLabel("Go to passage");
  await passage.fill("25");
  await button("Go").click();
  const saved = page.locator('[data-sentence="24"]');
  await expect(saved).toBeInViewport();
  await button("Play").click();
  await expect(page.locator(".reading-reader")).toHaveAttribute(
    "data-listening-focus",
    "true",
  );
  await expect(page.locator('[data-sentence="0"]')).toBeInViewport();
  await page.waitForFunction(
    () => document.querySelector("audio")!.currentTime > 0.5,
  );
  await button("Pause").click();
  await expect(page.locator('[data-sentence="0"]')).toBeInViewport();
  await button("Book options").click();
  await button("Book contents").click();
  await expect(passage).toHaveValue(/^[12]$/);
  await button("Resume reading").click();
  await expect(saved).toBeInViewport();
  await button("Book options").click();
  await button("Book contents").click();
  await expect(passage).toHaveValue("25");
});

test(
  "The reader marks the spoken cue and holds it at the " + "pause boundary",
  async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/qa/reading.html?wordDialog=reading");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await page.waitForFunction(
      () =>
        (document.querySelector("audio")?.readyState ?? 0) >=
        HTMLMediaElement.HAVE_CURRENT_DATA,
    );
    await button("Playback options").click();
    await page
      .getByRole("group", { name: "Playback speed" })
      .getByRole("button", { name: "0.5×", exact: true })
      .click();
    await page.getByLabel("Pause after each passage").check();
    await button("Close Playback options").click();
    const current = page.locator('.reading-passage[aria-current="true"]');
    // Record transient on-screen states in the browser, even on slow devices
    // where a short cue can finish between two automation round trips.
    const observed = await page.evaluateHandle(() => {
      const seen = new Set<number>();
      const idle = document.querySelector(".reading-cue svg")!;
      const idleColor = getComputedStyle(idle).backgroundColor;
      const observer = new MutationObserver(() => {
        const el = document.querySelector<HTMLElement>(
          ".reading-passage[data-playing]",
        );
        const cue = el?.querySelector(".reading-cue svg");
        if (
          el &&
          cue &&
          el.getAttribute("aria-current") === "true" &&
          getComputedStyle(cue).backgroundColor !== idleColor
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
    const round = () =>
      page.locator(".reader-transport .reading-play").evaluate((b) => {
        const r = b.getBoundingClientRect();
        return (
          r.width === r.height &&
          r.height >= 48 &&
          getComputedStyle(b).borderRadius === "50%"
        );
      });
    expect(await round()).toBe(true);
    await button("Play").click();
    await expect(button("Continue to next sentence")).toBeVisible({
      timeout: 20000,
    });
    await expect(current).toHaveAttribute("data-sentence", "1");
    await expect(current).not.toHaveAttribute("data-playing", "true");
    expect(await round()).toBe(true);
    await button("Continue to next sentence").click();
    await expect
      .poll(() => observed.evaluate((seen) => [...seen]))
      .toEqual([1, 2]);
    await expect(button("Continue audio")).toBeVisible({ timeout: 20000 });
    await expect(current).toHaveAttribute("data-sentence", "2");
  },
);
