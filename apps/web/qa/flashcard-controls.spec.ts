import { expect, test, type Page } from "@playwright/test";

async function openCards(page: Page) {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  await page.getByRole("button", { name: /^Flashcards/ }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Recording 1 example.")).toBeVisible();
}

test("committed ratings cannot be undone or graded a second time", async ({
  page,
}) => {
  await openCards(page);
  const reveal = page.getByRole("button", { name: "Show answer" });
  for (let n = 0; n < 2; n++) {
    await reveal.click();
    await page.keyboard.press("3");
  }
  await expect(page.getByText("Recording 3 example.")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("Recording 2 example.")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("Recording 2 example.")).toBeVisible();
  await page.keyboard.press("3");
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText("Recording 3 example.")).toBeVisible();
});

test("a recorded example is available without speech synthesis", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "speechSynthesis", { value: null });
    class Source {
      static isTypeSupported() {
        return true;
      }
    }
    Object.defineProperty(window, "MediaSource", { value: Source });
  });
  await openCards(page);
  const line = page.getByRole("button", { name: /Play this line/ });
  await expect(line).toBeVisible();
  await line.focus();
  await line.press("Enter");
  await expect(page.getByRole("status")).toContainText("Audio unavailable");
  await page.getByRole("button", { name: "Retry line audio" }).click();
  await expect(page.getByRole("status")).toContainText("Audio unavailable");
  await expect(page.getByRole("button", { name: "Show answer" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Play 単語1 again/ }),
  ).toHaveCount(0);
});

test("production reveals and announces the meaning being rated", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&cardMeanings");
  await page.getByRole("button", { name: /^Flashcards/ }).click();
  await page.getByRole("radio", { name: "Production" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("to make a phone call")).toBeVisible();
  await expect(page.getByText("かける", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer" }).click();
  const current = page
    .getByRole("list", { name: "Meanings" })
    .locator('[aria-current="step"]');
  await expect(current).toContainText("to make a phone call");
  await page.getByRole("button", { name: /Good/ }).click();
  await expect(current).toContainText("to hang or suspend something");
  await expect(page.getByRole("status")).toContainText("Rate meaning 2 of 3");
  await page.getByRole("button", { name: "Undo last rating" }).click();
  await expect(current).toContainText("to make a phone call");
});

test("recall estimates are opt-in and only appear on answers", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&cardMeanings");
  await page.getByRole("button", { name: /^Flashcards/ }).click();
  const setting = page.getByLabel("Show estimated recall on answers");
  await expect(setting).not.toBeChecked();
  await setting.check();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const estimates = page.getByText("Estimated recall 0%", { exact: true });
  await expect(estimates).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(estimates).toHaveCount(3);
});
