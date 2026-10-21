import { test, expect } from "@playwright/test";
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
