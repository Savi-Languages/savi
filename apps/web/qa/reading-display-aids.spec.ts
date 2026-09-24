import { expect, test } from "@playwright/test";

test("Reader display settings visibly control furigana, translations, and word colors", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Reader settings", exact: true }).click();

  const furigana = page.getByLabel("Furigana", { exact: true });
  const translations = page.getByLabel("Show English translations", { exact: true });
  const colors = page.getByLabel("Color words by learning status", { exact: true });
  await expect(furigana).toBeChecked();
  await expect(translations).toBeVisible();
  await expect(colors).toBeChecked();

  await translations.check();
  await page.getByRole("button", { name: "Close Reader settings", exact: true }).click();

  const firstPassage = page.locator('[data-sentence="0"]');
  await expect(firstPassage.locator("rt")).toHaveText(["あめ", "やんだ"]);
  await expect(firstPassage.locator(".word-known")).toContainText("雨");
  await expect(firstPassage.locator(".reading-passage-translation"))
    .toHaveText("The rain stopped.");

  await page.getByRole("button", { name: "Reader settings", exact: true }).click();
  await colors.uncheck();
  await page.getByRole("button", { name: "Close Reader settings", exact: true }).click();
  await expect(firstPassage.locator(".word-known")).toHaveCount(0);
});
