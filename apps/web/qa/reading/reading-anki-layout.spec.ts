import { test, expect } from "@playwright/test";
import { rainLookup } from "../readingLookups";

test("Anki audio option stays beside its label and toggles as one row", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page.getByRole("button", { name: "Study preferences" }).click();
  await page
    .getByRole("checkbox", { name: "Show Anki export in word study" })
    .check();
  await page.getByRole("button", { name: "Close Study preferences" }).click();
  await page.getByRole("button", rainLookup).click();
  await page.getByText("Export to Anki", { exact: true }).click();
  const label = page
    .locator("label")
    .filter({ hasText: "Original sentence audio on the back" });
  const checkbox = label.getByRole("checkbox");
  const layout = await label.evaluate((el) => {
    const input = el.querySelector("input")!.getBoundingClientRect();
    const range = document.createRange();
    const text = [...el.childNodes].find(
      (n) =>
        n.nodeType === Node.TEXT_NODE &&
        n.textContent?.includes("Original sentence"),
    );
    if (text) range.selectNode(text);
    else range.selectNodeContents(el.querySelector("span")!);
    const caption = range.getBoundingClientRect();
    return {
      inputRight: input.right,
      captionLeft: caption.left,
      inputY: input.y + input.height / 2,
      captionTop: caption.top,
      captionBottom: caption.bottom,
    };
  });
  expect(layout.inputRight).toBeLessThanOrEqual(layout.captionLeft - 6);
  expect(layout.inputY).toBeGreaterThanOrEqual(layout.captionTop);
  expect(layout.inputY).toBeLessThanOrEqual(layout.captionBottom);
  await expect(checkbox).toBeChecked();
  await label.click();
  await expect(checkbox).not.toBeChecked();
});
