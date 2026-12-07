import { expect, test } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

test("an open Review page rolls over to a new local day", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-07T07:59:40Z") });
  await page.clock.pauseAt(new Date("2026-12-07T07:59:45Z"));
  await page.goto("/qa/?surface=menu");
  const recall = page.getByRole("region", { name: "Estimated word recall" });
  await expect(recall.getByText("2 words reviewed today")).toBeVisible();
  await page.clock.fastForward(25_000);
  await expect(recall.getByText("0 words reviewed today")).toBeVisible();
  await expect(recall.getByText("Harder to recall")).toBeVisible();
});

test("a short landscape sidebar scrolls without moving the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 220 });
  await page.goto("/qa/?surface=menu");
  const nav = page.getByRole("navigation", { name: "Main" });
  const settings = nav.getByRole("button", { name: "Settings" });
  await settings.focus();
  await expect(settings).toBeInViewport({ ratio: 1 });
  expect(await nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
