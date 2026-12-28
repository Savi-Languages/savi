import { test, expect } from "@playwright/test";

test(
  "queued Anki failure and retry remain " + "visible in their active sheets",
  async ({ page }) => {
    await page.goto("/qa/reading.html?pendingAnki");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await expect(page.getByText("Anki exports", { exact: true })).toHaveCount(
      0,
    );
    await page.getByText("Word study", { exact: true }).click();
    await page.getByLabel("Show Anki export in word study").check();
    await page.getByText("Anki exports", { exact: true }).click();
    await page
      .getByRole("button", { name: "Retry pending exports", exact: true })
      .click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "AnkiConnect is unavailable",
    );
  },
);
