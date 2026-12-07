import { expect, test } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

test("all six navigation labels fit when text doubles", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/?surface=menu");
  const nav = page.getByRole("navigation", { name: "Main" });
  const largeText = await page.addStyleTag({
    content: "nav button > span { font-size: 22px }",
  });
  const rows = () =>
    nav.locator("button").evaluateAll((buttons) => {
      const tops = buttons.map((el) => el.getBoundingClientRect().top);
      return new Set(tops).size;
    });
  await expect.poll(rows).toBe(2);
  const controls = nav.getByRole("button");
  await expect(controls).toHaveCount(6);
  for (const control of await controls.all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
    await control.click({ trial: true });
    expect(
      await control.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const label = button.querySelector("span")!.getBoundingClientRect();
        return label.left >= box.left && label.right <= box.right;
      }),
    ).toBe(true);
  }
  await largeText.evaluate((style) => style.remove());
  await expect.poll(rows).toBe(1);
});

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
