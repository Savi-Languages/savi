import { test, expect } from "@playwright/test";
import { openReadingImport } from "./openReadingImport";
import { rainLookup } from "./readingLookups";

test(
  "book flows across the old page boundary and resumes the visible " +
    "passage",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await expect(
      page.getByRole("navigation", { name: "Book pages" }),
    ).toHaveCount(0);
    await page.locator('[data-sentence="23"]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-sentence="24"]')).toBeAttached();
    await page.locator('[data-sentence="27"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1100);
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await expect(page.locator('[data-sentence="27"]')).toBeInViewport();
  },
);

test(
  "sentence study exposes replay, continue and lookup without crowding " +
    "every line",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    // The audio URL resolves asynchronously. Check the settled controls,
    // since the text-only action can appear briefly while audio loads.
    const tools = page.locator('[data-sentence="0"] .reading-line-tools');
    await expect(
      tools.getByRole("button", { name: "Play passage 1", exact: true }),
    ).toBeVisible();
    await expect(tools.locator("button")).toHaveCount(1);
    await page
      .getByRole("button", { name: "Replay options", exact: true })
      .click();
    await page
      .getByRole("switch", { name: "Pause after each sentence", exact: true })
      .check();
    await page
      .getByRole("button", { name: "Close Replay options", exact: true })
      .click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const study = page.getByRole("group", { name: "Sentence study" });
    await expect(study).toBeVisible({ timeout: 7000 });
    await study.getByRole("button", { name: "Study sentence" }).click();
    await expect(page.getByRole("dialog", { name: "Passage 1" })).toBeVisible();
    await page
      .getByRole("button", { name: "Add bookmark for passage 1" })
      .click();
    await expect(
      page.getByRole("button", { name: "Remove bookmark for passage 1" }),
    ).toBeVisible();
    await page
      .getByRole("dialog")
      .getByRole("button", rainLookup)
      .click();
    await expect(
      page.getByRole("dialog", { name: "雨", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("noun rain", { exact: true })).toBeVisible();
  },
);

test(
  "jumping into a long book loads nearby text and preserves the viewport " +
    "when reading earlier",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await openReadingImport(page);
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles({
        name: "Long book.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(
          Array.from(
            { length: 400 },
            (_, i) =>
              `第${i + 1}節。静かな道を歩きながら、新しい一日のことを考えました。`,
          ).join("\n"),
        ),
      });
    await page
      .getByRole("button", { name: "Add to my library", exact: true })
      .click();
    expect(await page.locator("[data-sentence]").count()).toBeLessThan(100);
    await page.getByRole("button", { name: "Read", exact: true }).click();
    const tools = page.locator('[data-sentence="0"] .reading-line-tools');
    await expect(
      tools.getByRole("button", { name: "Study passage 1", exact: true }),
    ).toBeVisible();
    await expect(tools.locator("button")).toHaveCount(1);
    await page.getByRole("button", { name: "Book contents" }).click();
    await page.getByLabel("Go to passage", { exact: true }).fill("300");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await expect(page.locator('[data-sentence="299"]')).toBeInViewport();
    expect(await page.locator("[data-sentence]").count()).toBeLessThan(100);
    await page.getByRole("button", { name: "Read earlier passages" }).click();
    await expect(page.locator('[data-sentence="275"]')).toBeInViewport();
    await page.locator('[data-sentence="345"]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-sentence="345"]')).toBeInViewport();
    await expect(page.locator('[data-sentence="346"]')).toBeAttached();
  },
);

test("kanji is visible directly while examples and AI stay expandable", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  await expect(
    page.getByRole("region", { name: "Kanji and mnemonics" }),
  ).toContainText("雨 · あめ / ウ · rain");
  await expect(
    page
      .locator("details")
      .getByRole("region", { name: "Kanji and mnemonics" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Example sentences" }),
  ).not.toBeVisible();
  await page.getByText("Examples and AI explanation", { exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Example sentences" }),
  ).toContainText("It is raining.");
  await page
    .getByRole("button", { name: "Generate explanation with AI", exact: true })
    .click();
  await expect(
    page.getByText(
      "Dictionary readings and kanji · AI-generated explanations",
      { exact: true },
    ),
  ).toBeVisible();
  await page.locator(".reading-dialog-body").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("button", { name: "Learn this word", exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Close 雨", exact: true }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Close 雨", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
