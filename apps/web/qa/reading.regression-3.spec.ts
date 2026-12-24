import { test, expect } from "@playwright/test";
import { rainLookup } from "./readingLookups";

test("saving a word confirms success inside the open study sheet", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  await page.getByRole("button", { name: "Save word", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText(
    "Saved to your Savi bookmarks.",
  );
});
