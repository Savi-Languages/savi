import { test, expect } from "@playwright/test";
test("transcript pagination stays above the persistent player", async ({ page }, info) => {
  await page.goto("/qa/english.html?player");
  await expect(page.getByText("Platform English subtitles")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open the player", exact: true })).toBeVisible();
  const scroller = page.locator(".english-transcript");
  const next = page.getByRole("button", { name: "Next", exact: true });
  const pagination = page.getByRole("navigation", { name: "Transcript pages" });
  await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const controls = await pagination.boundingBox();
  const dock = await page.getByRole("button", { name: "Open the player", exact: true }).boundingBox();
  expect(controls).not.toBeNull();
  expect(dock).not.toBeNull();
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(dock!.y);
  expect(await next.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("english-pagination-with-player.png") });
  await next.click();
  await expect(page.getByText(/^Sentence 21\./)).toBeVisible();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
  const before = await scroller.boundingBox();
  await page.getByRole("button", { name: "Close the player", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open the player", exact: true })).toHaveCount(0);
  await expect.poll(async () => (await scroller.boundingBox())!.height).toBeGreaterThan(before!.height);
});
test("English-only reader paginates official subtitles without AI or review events", async ({ page }, info) => {
  await page.goto("/qa/english.html");
  await expect(page.getByText("Platform English subtitles")).toBeVisible();
  await expect(page.getByText(/^Sentence 1\./)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^Sentence 21\./)).toBeVisible();
  expect(await page.locator(".english-transcript").evaluate((el) => el.scrollTop)).toBe(0);
  expect(
    await page.evaluate(() =>
      (window as any).englishQaCalls.some(
        (c: any) => c.path.includes("/ai/") || c.path.includes("/events") || c.path.includes("/rate"),
      ),
    ),
  ).toBe(false);
  await page.screenshot({ path: info.outputPath("english-reader.png"), fullPage: true });
});
test("generated reading remains labeled and bounded to one page", async ({ page }) => {
  await page.goto("/qa/english.html?generated");
  await expect(page.getByText(/Machine translation/)).toBeVisible();
  await expect(page.getByText("The rain was getting stronger, so we decided to return home.")).toHaveCount(20);
  expect(
    await page.evaluate(() => (window as any).englishQaCalls.filter((c: any) => c.path === "/v2/ai/chat").length),
  ).toBe(20);
});
