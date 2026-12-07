import { test, expect } from "@playwright/test";

test("the examples checkbox and label share a touch target", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Reader settings" }).click();
  await page.getByText("Word study", { exact: true }).click();
  const label = page
    .locator("label")
    .filter({ hasText: "Automatically show examples and AI explanations" });
  const checkbox = label.getByRole("checkbox");
  const layout = await label.evaluate((el) => {
    const input = el.querySelector("input")!.getBoundingClientRect();
    const range = document.createRange();
    const text = [...el.childNodes].find(
      (n) =>
        n.nodeType === Node.TEXT_NODE &&
        n.textContent?.includes("Automatically show examples"),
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
  await expect(checkbox).not.toBeChecked();
  await label.click();
  await expect(checkbox).toBeChecked();
});
