import { test, expect } from "@playwright/test";
import { rainLookup } from "./readingLookups";

test(
  "saved definitions and translations survive reload and unavailable " +
    "services",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByLabel("Sentence translation in word dialogs", {
        exact: true,
      })
      .uncheck();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    await page.getByRole("button", rainLookup).click();
    await expect(
      page.getByText("Definition saved for offline use", { exact: true }),
    ).toBeVisible();
    const phrase = page.getByRole("region", {
      name: "Selected text translation",
    });
    const full = page.getByRole("region", { name: "Sentence translation" });
    await page
      .getByRole("button", {
        name: "Translate selected word or phrase",
        exact: true,
      })
      .click();
    await expect(phrase).toHaveText("rain");
    await expect(full).toBeHidden();
    await page
      .getByRole("button", { name: "Translate sentence", exact: true })
      .click();
    await expect(phrase).toHaveText("rain");
    await expect(
      page.getByText("Translation saved on this device", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Sentence translation" }),
    ).toContainText("The rain stopped.");
    await page
      .getByRole("button", { name: "Hide translation", exact: true })
      .click();
    await expect(
      page.getByRole("region", { name: "Sentence translation" }),
    ).toBeHidden();
    await page.goto("/qa/reading.html?studyOffline=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainLookup).click();
    // The dialog translation preference is off. A cached sentence
    // stays hidden until requested, even after translating a selection.
    await expect(phrase).toBeHidden();
    await expect(full).toBeHidden();
    await page
      .getByRole("button", { name: "Show translation", exact: true })
      .click();
    // The per-book English subtitle preference is off. A cached sentence
    // stays hidden until requested, even after translating a selection.
    await expect(phrase).toBeHidden();
    await expect(full).toBeHidden();
    await page
      .getByRole("button", { name: "Show translation", exact: true })
      .click();
    await expect(
      page.getByText("Definition saved for offline use", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Sentence translation" }),
    ).toContainText("The rain stopped.");
    await page
      .getByRole("button", { name: "Refresh definition", exact: true })
      .click();
    await expect(
      page.getByText(
        /Could not refresh. Your saved definition is still available./,
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Definition saved for offline use", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Update translation", exact: true })
      .click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Study services offline" })
        .last(),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Sentence translation" }),
    ).toContainText("The rain stopped.");
  },
);

test(
  "word cards select precise original word audio and explain sentence " +
    "fallback",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainLookup).click();
    await page.getByText("Export to Anki", { exact: true }).click();
    await page.getByLabel("Card front", { exact: true }).selectOption("word");
    await expect(
      page.getByLabel("Original word audio on the back", { exact: true }),
    ).toBeChecked();
    await page
      .getByLabel("Card front", { exact: true })
      .selectOption("sentence");
    await expect(
      page.getByLabel("Original sentence audio on the back", { exact: true }),
    ).toBeChecked();
  },
);

test(
  "native export receives one-second word audio instead of the " +
    "three-second sentence",
  async ({ page }) => {
    let result: { audioBase64: string; front: string } | undefined;
    await page.exposeFunction("recordAnkiPreview", (payload: typeof result) => {
      result = payload;
    });
    await page.addInitScript(() => {
      window.addEventListener("savi.qa.anki-file", (event) => {
        (
          window as unknown as { recordAnkiPreview: (value: unknown) => void }
        ).recordAnkiPreview((event as CustomEvent).detail);
      });
    });
    await page.goto("/qa/reading.html?ankiFilePreview=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainLookup).click();
    await expect(
      page.getByText("Definition saved for offline use", { exact: true }),
    ).toBeVisible();
    await page.getByText("Export to Anki", { exact: true }).click();
    await page.getByLabel("Card front", { exact: true }).selectOption("word");
    await page
      .getByRole("button", { name: "Create Anki deck file", exact: true })
      .click();
    await expect.poll(() => result?.front).toBe("雨");
    const wav = Buffer.from(result!.audioBase64, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBe(32044);
    await expect(page.getByText(/Anki deck prepared/).first()).toBeVisible();
  },
);
