import { test, expect } from "@playwright/test";

test("preview dictionary does not substitute rain for other words", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "猫 (ねこ): look up", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "猫", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: /^cat$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: /^rain$/ }),
  ).toHaveCount(0);
});
