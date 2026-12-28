import { test, expect } from "@playwright/test";

test(
  "contents supports a visible Go action and rejects invalid passage " +
    "numbers",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Book contents" }).click();
    const passage = page.getByLabel("Go to passage", { exact: true });
    await passage.fill("0");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Book contents" }),
    ).toBeVisible();
    await passage.fill("25");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open passage 25", exact: true }),
    ).toBeVisible();
  },
);
