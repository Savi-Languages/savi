import { rainLookup } from "../readingLookups";
import { test, expect } from "@playwright/test";

test("AI meanings fit between selection and kanji", async ({ page }) => {
  await page.goto("/qa/reading.html?emptyDictionary=1");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "木の葉: look up", exact: true })
    .first()
    .click();
  const phrase = page.getByRole("region", { name: "Phrase in context" });
  await expect(phrase).toContainText("tree leaves");
  await expect(phrase.locator(".reader-phrase-meaning p")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toContainText("Tiny drops of water");
  await expect(
    page.getByRole("heading", { name: "Kanji and mnemonics" }),
  ).toBeVisible();
  const gaps = await phrase.evaluate((section) => {
    const previous = section.previousElementSibling!.getBoundingClientRect();
    const next = section.nextElementSibling!.getBoundingClientRect();
    const title = section.querySelector("h3")!.getBoundingClientRect();
    const meaning = section
      .querySelector(".reader-phrase-meaning p:last-child")!
      .getBoundingClientRect();
    return [title.top - previous.bottom, next.top - meaning.bottom];
  });
  for (const gap of gaps) {
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(gap).toBeLessThanOrEqual(20);
  }
  await expect(phrase).not.toContainText(/boundary|starts inside|ends inside/);
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
});

test("a failed dictionary lookup can retry without reopening the word", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failDictionary=once");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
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
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("alert")).toContainText(
      "load the dictionary",
    );
    await expect(
      dialog.getByRole("region", { name: "Dictionary details" }),
    ).toContainText("limited sample dictionary");
    await expect(page.getByRole("dialog")).not.toContainText(
      "No dictionary entry found",
    );
  },
);
