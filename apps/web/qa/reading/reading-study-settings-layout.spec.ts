import { rainLookup } from "../readingLookups";
import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";

test("a ja-JP book appears on the Japanese shelf with word study", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?bookLanguage=ja-JP");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page.locator('article p[lang="ja-JP"]').first()).toBeVisible();
  await button("Book options").click();
  await button("Reader settings").click();
  await expect(
    page.getByText("Offline Japanese dictionary", { exact: true }),
  ).toBeVisible();
  await button("Close Reader settings").click();
  await page.getByRole("button", rainLookup).click();
  const sheet = page.getByRole("dialog", { name: "雨", exact: true });
  await expect(
    sheet.getByRole("listitem").filter({ hasText: /^rain$/ }),
  ).toBeVisible();
  await expect(
    sheet.getByText("Kanji and mnemonics", { exact: true }).first(),
  ).toBeVisible();
  await button("Show examples and AI explanation").click();
  await expect(
    sheet.getByRole("region", { name: "Example sentences" }),
  ).toContainText("It is raining.");
});

for (const annotated of [false, true]) {
  test(`Spanish pronunciation settings follow the data (${annotated})`, async ({
    page,
  }) => {
    await page.goto("/qa/reading.html");
    await openBookImport(page);
    await page.getByLabel("Text or aligned transcript").setInputFiles({
      name: "Saludo.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          title: "Saludo",
          lang: "es",
          sentences: [
            {
              text: "Hola",
              words: annotated
                ? [{ text: "Hola", reading: "O-la" }]
                : undefined,
            },
          ],
        }),
      ),
    });
    await page.getByRole("button", { name: "Add to my library" }).click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Reader settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Reader settings" });
    await expect(dialog.getByText("Offline Japanese dictionary")).toHaveCount(
      0,
    );
    await expect(dialog.getByLabel("Furigana")).toHaveCount(0);
    await expect(dialog.getByLabel("Pronunciation guides")).toHaveCount(
      annotated ? 1 : 0,
    );
  });
}

test("the examples checkbox and label share a touch target", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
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
