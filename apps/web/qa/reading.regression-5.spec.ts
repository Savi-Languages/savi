import { test, expect } from "@playwright/test";

test(
  "queued Anki failure " +
    "and retry remain " +
    "visible in their " +
    "active sheets",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: /^雨 \(あめ\)(?:, known)?: look up$/ })
      .click();
    await page.getByText("Export to Anki", { exact: true }).click();
    await page
      .getByLabel("Original sentence audio on the back", { exact: true })
      .uncheck();
    await page
      .getByRole("button", { name: "Export card to Anki", exact: true })
      .click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "Your export is saved here for retry.",
    );
    await page.getByRole("button", { name: "Close 雨", exact: true }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Retry pending exports", exact: true })
      .click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "AnkiConnect is unavailable",
    );
  },
);
