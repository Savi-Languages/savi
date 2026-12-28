import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";

test(
  "library distinguishes local audio, a timed transcript needing audio " +
    "and text-only books",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: "Book display" }).click();
    await page.getByRole("switch", { name: "Show details" }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /雨上がりの散歩/ }),
    ).toContainText("Audio on this device", { timeout: 2000 });
    for (const [title, sentences, label] of [
      [
        "Timed without audio",
        [{ text: "雨です。", startMs: 0, endMs: 3000 }],
        "Audio needed",
      ],
      ["Text without audio", [{ text: "雨です。" }], "Text only"],
    ] as const) {
      await openBookImport(page);
      await page
        .getByLabel("Text or aligned transcript", { exact: true })
        .setInputFiles({
          name: `${title}.json`,
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify({ title, lang: "ja", sentences })),
        });
      await page
        .getByRole("button", { name: "Add to my library", exact: true })
        .click();
      await expect(
        page.getByRole("article", { name: "Book text" }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Back to reading library", exact: true })
        .click();
      const resumed = page.getByRole("button", { name: new RegExp(title) });
      await expect(resumed).toContainText(label);
      await expect(resumed.locator("small")).toHaveText("Passage 1 of 1");
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  },
);
