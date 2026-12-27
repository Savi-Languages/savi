import { expect, test } from "@playwright/test";

test(
  "Reader display settings visibly control furigana, translations, and " +
    "word colors",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Book options", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();

    const furigana = page.getByLabel("Furigana", { exact: true });
    const translations = page.getByLabel("Show English translations", {
      exact: true,
    });
    const colors = page.getByLabel("Color words by learning status", {
      exact: true,
    });
    await expect(furigana).toBeChecked();
    await expect(translations).toBeVisible();
    await expect(colors).toBeChecked();

    await translations.check();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();

    const firstPassage = page.locator('[data-sentence="0"]');
    await expect(firstPassage.locator("rt")).toHaveText(["あめ", "やんだ"]);
    await expect(firstPassage.locator(".word-known")).toContainText("雨");
    await expect(firstPassage.locator(".word-known")).toHaveAccessibleName(
      "雨 (あめ), known: look up",
    );
    await expect(
      firstPassage.locator(".reading-passage-translation"),
    ).toHaveText("The rain stopped.");
    await expect
      .poll(() =>
        firstPassage
          .locator(".reading-passage-translation")
          .evaluate((translation) =>
            Number.parseFloat(getComputedStyle(translation).fontSize),
          ),
      )
      .toBeGreaterThanOrEqual(16);

    await page
      .getByRole("button", { name: "Book options", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await colors.uncheck();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    await expect(firstPassage.locator(".word-known")).toHaveCount(0);
  },
);

test(
  "a colored Reader word can be marked " + "known and becomes neutral white",
  async ({ page }) => {
    await page.goto("/qa/reading.html?colorStates=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();

    await page
      .getByRole("button", { name: "Book options", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    const key = page.getByRole("list", { name: "Word color key" });
    await expect(key).toContainText("Blue · Learning");
    await expect(key).toContainText("Dark blue · Seen before");
    await expect(key).toContainText("Orange · New to your recorded history");
    await expect(key).toContainText("White · Known, grammar, or unassessed");
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();

    const firstPassage = page.locator('[data-sentence="0"]');
    const learningWord = firstPassage.locator(".word-studied", {
      hasText: "止んだ",
    });
    const grammar = firstPassage.locator(".reading-word", { hasText: /^が$/ });
    await expect(grammar).not.toHaveClass(/word-encountered/);
    await expect(learningWord).toHaveCount(1);
    await expect(learningWord).toHaveAccessibleName(
      /止んだ.*learning.*look up/i,
    );
    await learningWord.click();
    await page.getByRole("button", { name: "Mark as known" }).click();

    await expect(
      firstPassage.locator(".word-studied", { hasText: "止んだ" }),
    ).toHaveCount(0);
    const knownWord = firstPassage.locator(".word-known", {
      hasText: "止んだ",
    });
    await expect(knownWord).toHaveCount(1);
    await expect
      .poll(() =>
        knownWord.evaluate(
          (word) =>
            getComputedStyle(word).color ===
            getComputedStyle(word.closest(".reading-reader")!).color,
        ),
      )
      .toBe(true);
    await expect(
      page.getByText("Marked known in your Soak vocabulary."),
    ).toBeVisible();
  },
);
