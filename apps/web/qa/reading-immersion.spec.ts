import { rainLookup } from "./readingLookups";
import { openBookImport } from "./openBookImport";
import { test, expect } from "@playwright/test";

test(
  "book flows across the old page boundary and resumes the visible " +
    "passage",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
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
    const row = page.locator('[data-sentence="0"]');
    await expect(
      row.getByRole("button", { name: "Play passage 1" }),
    ).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Open passage 1" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Playback options" }).click();
    await page.getByLabel("Pause after each passage", { exact: true }).check();
    await page.getByRole("button", { name: "Close Playback options" }).click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    // Separate real media time from the UI response. A busy emulator
    // can stop rendering for several seconds even while audio is playing.
    await page.waitForFunction(
      () => {
        const audio = document.querySelector("audio");
        return audio && audio.currentTime > 0 && audio.paused && !audio.ended;
      },
      undefined,
      { timeout: 20_000 },
    );
    const study = page.getByRole("group", { name: "Sentence study" });
    await expect(study).toBeVisible({ timeout: 7000 });
    const audio = page.locator("audio").first();
    await expect(audio).toHaveJSProperty("paused", true);
    await study.getByRole("button", { name: "Study sentence" }).click();
    const passageSheet = page.getByRole("dialog", { name: "Passage 1" });
    await expect(passageSheet).toBeVisible();
    await passageSheet.getByRole("button", { name: "Save passage" }).click();
    await expect(
      passageSheet.getByRole("button", { name: "Remove saved passage" }),
    ).toHaveAttribute("aria-pressed", "true");
    await passageSheet.getByRole("button", rainLookup).click();
    await expect(
      page.getByRole("dialog", { name: "雨", exact: true }),
    ).toBeVisible();
    const meanings = page.getByRole("region", { name: "Dictionary meanings" });
    await expect(meanings.getByRole("heading", { name: "noun" })).toBeVisible();
    await expect(meanings.getByRole("listitem")).toHaveText("rain");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("Dictionary details").click();
    const details = page.getByRole("region", { name: "Dictionary details" });
    await details.getByRole("button", { name: "Remove saved copy" }).click();
    await details.getByRole("button", { name: "Save offline" }).click();
    await expect(
      details.getByRole("button", { name: "Remove saved copy" }),
    ).toBeVisible();
    await button("Dictionary details").click();
    await expect(details).toBeHidden();
    await expect(meanings).toBeVisible();
  },
);

test(
  "jumping into a long book loads nearby text and preserves the viewport " +
    "when reading earlier",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await openBookImport(page);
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
    await page.getByRole("button", { name: "Book options" }).click();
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

test("dictionary opens first with details on demand", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  await expect(
    page.getByRole("region", { name: "Example sentences" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Kanji and mnemonics")).toContainText("あめ");
  await page
    .getByRole("button", { name: "Show examples and AI explanation" })
    .click();
  await expect(
    page.getByRole("region", { name: "Kanji and mnemonics" }),
  ).toContainText("rain");
  await expect(
    page
      .locator("details")
      .getByRole("region", { name: "Kanji and mnemonics" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Examples and AI explanation", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Example sentences" }),
  ).toContainText("It is raining.");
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
