import { expect, test, type Page } from "@playwright/test";

async function openCards(page: Page) {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  await page.getByRole("button", { name: "Start review", exact: true }).click();
  await expect(page.getByText("Recording 1 example.")).toBeVisible();
}

test("two grades by default and four when enabled", async ({ page }) => {
  await openCards(page);
  await page.getByRole("button", { name: "Show answer" }).click();
  const grades = page.locator(".coast-grades button");
  await expect(grades.locator("strong")).toHaveText(["Forgot", "Remembered"]);
  await expect(grades.locator("small")).toHaveText([
    "This session",
    "Future review",
  ]);
  await expect(grades.first()).toHaveAccessibleName("Forgot");
  await expect(grades.last()).toHaveAccessibleName("Remembered");
  await page.keyboard.press("2");
  await expect(grades).toHaveCount(2);
  await page.evaluate(() => localStorage.setItem("soak.review.grades", "full"));
  await openCards(page);
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(grades).toHaveText(["Forgot", "Hard", "Remembered", "Easy"]);
});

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
  await expect(
    page.getByRole("heading", { name: "単語2", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("heading", { name: "単語2", exact: true }),
  ).toBeVisible();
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
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByRole("radio", { name: "Production" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start review", exact: true }).click();
  await expect(page.getByText("to make a phone call")).toBeVisible();
  await expect(page.getByText("かける", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer" }).click();
  const current = page.getByLabel("Dictionary definition");
  await expect(current).toContainText("to make a phone call");
  await page.getByRole("button", { name: /Remembered/ }).click();
  await expect(current).toContainText("to hang or suspend something");
  await expect(page.getByRole("status")).toContainText("Rate meaning 2 of 3");
  await page.getByRole("button", { name: "Undo last rating" }).click();
  await expect(current).toContainText("to make a phone call");
});

test("recall estimates are opt-in and only appear on answers", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&cardMeanings");
  await page.getByRole("button", { name: "Review options" }).click();
  const settings = page.getByRole("dialog", { name: "Review options" });
  const setting = settings.getByRole("switch", {
    name: "Show estimated recall on answers",
  });
  await expect(setting).not.toBeChecked();
  await setting.check();
  await expect(setting).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.getByRole("button", { name: "Start review", exact: true }).click();
  const estimates = page.getByText(/^Estimated recall /);
  await expect(estimates).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(estimates).toHaveText([
    "Estimated recall 25%",
    "Estimated recall 0%",
    "Estimated recall 0%",
  ]);
});

test("the last mixed card stays undoable until Done", async ({ page }) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&singleCard");
  await page.getByRole("button", { name: "Start review", exact: true }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.keyboard.press("3");
  const summary = page.locator(".due-finish");
  await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  await summary.getByRole("button", { name: "Undo last rating" }).click();
  await expect(page.getByText("単語1", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("3");
  await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  await summary.getByRole("button", { name: "Done" }).click();
  await expect(summary).toHaveCount(0);
});

test("episode summary undo changes a grade without a second write", async ({
  page,
}) => {
  await page.goto("/qa/?singleCard");
  await page.evaluate(() => localStorage.setItem("soak.review.grades", "full"));
  await page.getByRole("button", { name: "Antihero", exact: true }).click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  const grades = page.locator(".episode-grades button");
  await expect(grades).toHaveText(["Forgot", "Hard", "Remembered", "Easy"]);
  await page.keyboard.press("1");
  const summary = page.locator(".due-finish");
  await expect(summary.locator("dd")).toHaveText(["1", "0"]);
  await page.keyboard.press("ArrowLeft");
  await expect(grades).toHaveCount(4);
  await page.keyboard.press("2");
  await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  await expect(page.locator("body")).not.toHaveAttribute("data-grade-count");
  await page.getByRole("button", { name: "Back to episodes" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-grade-count", "1");
  await expect(page.locator("body")).toHaveAttribute(
    "data-episode-grade",
    "hard",
  );
});
