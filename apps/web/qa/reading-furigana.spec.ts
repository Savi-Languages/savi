import { test, expect } from "@playwright/test";

test(
  "Japanese imported furigana uses " + "hiragana without rewriting the text",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page
      .getByRole("button", { name: "＋ Add a book", exact: true })
      .click();
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles({
        name: "Hiragana guides.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            title: "Hiragana guides",
            lang: "ja",
            sentences: [
              {
                text: "旅行しない。",
                startMs: 0,
                endMs: 2000,
                words: [
                  {
                    text: "旅行",
                    reading: "リョコウ",
                    startMs: 0,
                    endMs: 1000,
                  },
                  {
                    text: "しない",
                    reading: "シナイ",
                    startMs: 1000,
                    endMs: 2000,
                  },
                ],
              },
            ],
          }),
        ),
      });
    await page
      .getByRole("button", { name: "Add to my library", exact: true })
      .click();
    const passage = page.locator('[data-sentence="0"]');
    await expect(passage.locator("rt")).toHaveText(["りょこう"]);
    await expect(passage).toContainText("しない。");
    await expect(passage).not.toContainText("リョコウ");
  },
);
