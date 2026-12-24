import { test, expect } from "@playwright/test";

test("empty dictionary results explain the missing entry", async ({ page }) => {
  await page.goto("/qa/reading.html?emptyDictionary=1");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page).toHaveURL(/\/qa\/reading\.html\?emptyDictionary=1$/);
  await page
    .getByRole("button", { name: "木の葉: look up", exact: true })
    .first()
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByText("No dictionary entry found for this word.", { exact: true }),
  ).toBeVisible();
});

test("a failed dictionary lookup can retry without reopening the word", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failDictionary=once");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  await expect(page.getByText(/Dictionary unavailable/)).toBeVisible();
  await page
    .getByRole("button", { name: "Retry dictionary", exact: true })
    .click();
  await expect(page.getByText("noun rain", { exact: true })).toBeVisible();
});

test(
  "missing preview data is not presented " + "as a missing dictionary word",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "木の葉: look up", exact: true })
      .first()
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "limited sample dictionary",
    );
    await expect(page.getByRole("dialog")).not.toContainText(
      "No dictionary entry found",
    );
  },
);
