import { test, expect } from "@playwright/test";

test("saving a word confirms success inside the open study sheet", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failBookmarkOnce");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("Ask a follow-up", { exact: true }).click();
  const body = sheet.locator(".reading-dialog-body");
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const save = sheet.getByRole("button", { name: "Save word", exact: true });
  await save.click();
  const failure = sheet.getByRole("alert");
  await expect(failure).toBeInViewport();
  await expect(failure).toContainText("could not be saved");
  await expect(sheet.getByText("Fixture bookmark outage")).toBeHidden();
  await save.click();
  const saved = sheet.getByRole("status").filter({
    hasText: "Saved to your Savi bookmarks.",
  });
  await expect(saved).toHaveText("Saved to your Savi bookmarks.");
  await expect(saved).toBeInViewport();
  await expect(failure).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close 雨" }).click();
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await page.getByRole("button", { name: "Open passage 1", exact: true })
    .click();
  await sheet.getByRole("button", { name: "Save passage" }).click();
  const passage = sheet.getByText("Passage saved to your Savi bookmarks.");
  await expect(passage).toBeInViewport();
});
