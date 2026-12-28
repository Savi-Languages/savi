import { rainLookup } from "../readingLookups";
import { test, expect } from "@playwright/test";

test("saving a word confirms success inside the open study sheet", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failBookmarkOnce");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  const sheet = page.getByRole("dialog", { name: "雨", exact: true });
  await expect(sheet).toBeVisible();
  const ratio = await sheet.evaluate(
    (el) => el.getBoundingClientRect().height / window.innerHeight,
  );
  expect(ratio).toBeCloseTo(0.7, 2);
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
    hasText: "Saved to Soak.",
  });
  await expect(saved).toHaveText("Saved to Soak.");
  await expect(saved).toBeInViewport();
  await expect(failure).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close 雨" }).click();
  await page
    .getByRole("button", { name: "Open passage 1", exact: true })
    .click();
  const passageSheet = page.getByRole("dialog", {
    name: "Passage 1",
    exact: true,
  });
  await passageSheet.getByRole("button", { name: "Save passage" }).click();
  const passage = passageSheet.getByText("Passage saved.");
  await expect(passage).toBeInViewport();
});
