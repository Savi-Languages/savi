import { test, expect } from "@playwright/test";
import { catLookup } from "./readingLookups";

test("preview dictionary does not substitute rain for other words", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", catLookup).click();
  await expect(
    page.getByRole("dialog", { name: "猫", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("noun cat", { exact: true })).toBeVisible();
  await expect(page.getByText("noun rain", { exact: true })).toHaveCount(0);
});
