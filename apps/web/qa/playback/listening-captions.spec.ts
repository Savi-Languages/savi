import { expect, test } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";

test("listening captions use an explicit mode and a keyboard reveal", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?wordDialog=episode&longMoment&httpAudio");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Listen").click();
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  const group = page.getByRole("group", { name: "Listening captions" });
  await expect(group.getByRole("button", { name: "Full" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await group.getByRole("button", { name: "Delayed" }).click();
  const intervals = page.getByRole("group", { name: "Caption delay" });
  await expect(btn("By line")).toHaveAttribute("aria-pressed", "true");
  const half = intervals.getByRole("button", { name: "0.5 s" });
  await half.press("Enter");
  await expect(half).toHaveAttribute("aria-pressed", "true");
  await expect(intervals).toBeInViewport();
  await page.keyboard.press("Escape");
  await btn("Reveal line").focus();
  await page.keyboard.press("Enter");
  const revealed = page.locator(".book-listen p[lang]");
  await expect(revealed).toBeVisible();
  await expect(revealed).toBeFocused();
  await expect(btn("Retry audio")).toHaveCount(0);
  await expect(revealed).toContainText("Harbour".repeat(9));
  await expect(revealed).toBeInViewport({ ratio: 1 });
  expect(await revealed.evaluate((el) => el.clientWidth)).toBeLessThan(640);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    const panel = page.locator(".book-listen");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await expect(revealed).toHaveCSS(
      "color",
      theme === "light" ? "rgb(16, 30, 51)" : "rgb(244, 248, 255)",
    );
    await page.screenshot({
      path: info.outputPath("hint-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await page.keyboard.press("Tab");
  await expect(btn("Open transcript")).toBeFocused();
  await expect(btn("Open transcript")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Tab");
  await expect(btn("Replay with full text")).toBeFocused();
  await expect(btn("Replay with full text")).toBeInViewport({ ratio: 1 });
  if (info.project.use.hasTouch) await btn("Open transcript").tap();
  else await btn("Open transcript").click();
  await expect(btn("Read")).toHaveAttribute("aria-pressed", "true");
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  await expect(group.getByRole("button", { name: "Delayed" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByText(/1 manual reveal\b.*1 switch to Read/),
  ).toBeVisible();
  await expect(half).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  await expect(half).toHaveAttribute("aria-pressed", "true");
  await btn("Full").click();
  await expect(intervals).toHaveCount(0);
});

test("full replay stays with the current cue and clears on seek", async ({
  page,
  browserName,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?wordDialog=episode&httpAudio=long");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  await btn("Delayed").click();
  const delay = page.getByRole("group", { name: "Caption delay" });
  await delay.getByRole("button", { name: "2 s" }).click();
  await delay.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath("reveal-after.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await btn("Listen").click();
  // Keep the regular player controls inside the fullscreen document.
  if (browserName === "chromium") {
    await page.evaluate(() => document.documentElement.requestFullscreen());
    await expect(page.locator("html:fullscreen")).toHaveCount(1);
  }
  const cue = page.locator(".book-listen p[lang]");
  await expect(btn("Reveal line")).toBeVisible();
  const replay = btn("Replay with full text");
  await replay.press("Enter");
  await expect(cue).toHaveText("猫。");
  const audio = page.locator("audio").first();
  await waitForAudioProgress(audio);
  if (info.project.use.hasTouch) await replay.tap();
  else await replay.click();
  await expect(cue).toHaveText("猫。");
  await expect(btn("Reveal line")).toHaveCount(0);
  await expect(audio).toHaveJSProperty("paused", true, { timeout: 15_000 });
  await page.getByRole("slider", { name: "Seek" }).press("Home");
  await expect(btn("Reveal line")).toBeVisible();
  await expect(cue).toHaveCount(0);
  if (info.project.use.hasTouch) await btn("Reveal line").tap();
  else await btn("Reveal line").press("Enter");
  await expect(cue).toHaveText("猫。");
  if (browserName === "chromium") {
    await btn("Player settings").click();
    await page
      .locator("summary")
      .filter({ hasText: "Transcript display" })
      .click();
    await btn("Full").click();
    await expect(btn("Full")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html:fullscreen")).toHaveCount(1);
    await page.evaluate(() => document.exitFullscreen());
  }
});

test("Only choosing Read counts and reload keeps only the mode", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?wordDialog=episode&httpAudio=long");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const options = async () => {
    await btn("Player settings").click();
    await page
      .locator("summary")
      .filter({ hasText: "Transcript display" })
      .click();
  };
  await options();
  await btn("Delayed").click();
  await page.keyboard.press("Escape");
  await btn("Listen").click();
  await expect(btn("Reveal line")).toBeVisible();
  await btn("Play").click();
  const audio = page.locator("audio").first();
  await waitForAudioProgress(audio);
  const cue = page.locator(".book-listen p[lang]");
  await expect(cue).toHaveText("猫。");
  await btn("Pause").click();
  await page.getByRole("slider", { name: "Seek" }).press("Home");
  await expect(btn("Reveal line")).toBeVisible();
  await expect(cue).toHaveCount(0);
  await btn("Read").click();
  await btn("Listen").click();
  await btn("Player settings").click();
  await btn("Find in episode").click();
  await page.getByRole("searchbox", { name: "Search transcript" }).fill("雨");
  await page
    .getByRole("dialog", { name: "Find in episode" })
    .getByRole("button", { name: /雨/ })
    .first()
    .click();
  await expect(btn("Listen")).toHaveAttribute("aria-pressed", "true");
  await options();
  await expect(
    page.getByText(/0 manual reveals.*1 switch.* to Read/),
  ).toBeVisible();
  await page.reload();
  await options();
  await expect(btn("Delayed")).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText(/0 manual reveals.*0 switches to Read/),
  ).toBeVisible();
});
