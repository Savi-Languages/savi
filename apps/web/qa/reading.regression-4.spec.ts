import { test, expect } from "@playwright/test";

test("empty dictionary results explain the missing entry", async ({ page }) => {
  await page.goto("/qa/reading.html?emptyDictionary=1");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "木の葉: look up", exact: true })
    .first()
    .click();
  const phrase = page.getByRole("region", { name: "Phrase in context" });
  await expect(phrase).toContainText("tree leaves");
  await expect(phrase).not.toContainText(/boundary|starts inside|ends inside/);
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
});

test("a failed dictionary lookup can retry without reopening the word", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failDictionary=once");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("load the dictionary");
  await dialog
    .getByRole("button", { name: "Retry dictionary", exact: true })
    .click();
  await expect(
    dialog.getByRole("listitem").filter({ hasText: /^rain$/ }),
  ).toBeVisible();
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
    await page.getByText("Dictionary details", { exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "limited sample dictionary",
    );
    await expect(page.getByRole("dialog")).not.toContainText(
      "No dictionary entry found",
    );
  },
);
