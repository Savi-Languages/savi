import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname.startsWith("/v2/")) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto("/qa/?surface=player");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
});

test("timer fits the player, can be changed and cancelled", async ({
  page,
}, info) => {
  await page.getByRole("button", { name: "Sleep timer", exact: true }).click();
  const options = page.getByRole("group", { name: "Sleep timer options" });
  await expect(options).toBeVisible();
  await page.screenshot({
    path: info.outputPath("sleep-timer-options.png"),
    fullPage: true,
  });
  const bounds = await options.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  for (const button of await page
    .locator(".buttons-row button, .sleep-timer-panel button")
    .all()) {
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await page.getByRole("button", { name: "15 min", exact: true }).click();
  const timer = page.getByRole("button", {
    name: /Sleep timer: 1[45]:\d\d remaining/,
  });
  await expect(timer).toBeVisible();
  await timer.click();
  await page.getByRole("button", { name: "30 min", exact: true }).click();
  await page
    .getByRole("button", { name: /Sleep timer: (30:00|29:\d\d) remaining/ })
    .click();
  await page.getByRole("button", { name: "Cancel timer" }).click();
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
});

test("expiry pauses real playback and permits deliberate resuming", async ({
  page,
}) => {
  await page.clock.install();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => !audio.paused))
    .toBe(true);
  await page.locator("audio").evaluate((audio) => {
    audio.currentTime = 10;
  });
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.currentTime))
    .toBeGreaterThanOrEqual(10);
  await page.getByRole("button", { name: "Sleep timer", exact: true }).click();
  await page.getByRole("button", { name: "5 min", exact: true }).click();
  await page.clock.fastForward(300_000);
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.paused))
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Sleep timer finished");
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator("audio")
        .evaluate((audio) => (audio.paused ? 0 : audio.currentTime)),
    )
    .toBeGreaterThanOrEqual(10);
});

test("keyboard activation of timer controls never toggles playback", async ({
  page,
}) => {
  const trigger = page.getByRole("button", {
    name: "Sleep timer",
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("group", { name: "Sleep timer options" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "15 min", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("button", { name: /Sleep timer: / }),
  ).toBeFocused();
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.paused))
    .toBe(true);
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("group", { name: "Sleep timer options" }),
  ).toBeHidden();
});
