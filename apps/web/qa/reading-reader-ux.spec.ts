import { expect, test } from "@playwright/test";

test("passage actions and playback position stay clear in Read mode", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();

  const firstPassage = page.locator('[data-sentence="0"]');
  const playPassage = page.getByRole("button", {
    name: "Play passage 1",
    exact: true,
  });
  await expect(playPassage.locator("svg")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Study passage 1", exact: true }),
  ).toHaveCount(0);

  await playPassage.click();
  await expect(firstPassage).toHaveAttribute("aria-current", "true");
  await expect(firstPassage).toHaveClass(/is-active/);
});

test("sentence pausing lives with the replay controls", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();

  const footer = page.locator(".reading-audio-bar");
  await expect(footer.getByLabel("Pause after each sentence")).toHaveCount(0);

  await page
    .getByRole("button", { name: "Replay options", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const sentencePause = dialog.getByLabel("Pause after each sentence", {
    exact: true,
  });
  await expect(sentencePause).toBeVisible();
  await sentencePause.check();
  await expect(sentencePause).toBeChecked();
});

test("word-analysis outages use reader-facing language", async ({ page }) => {
  await page.goto("/qa/reading.html?evidenceOffline=1");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();

  await expect(
    page.getByText("Word details are temporarily unavailable."),
  ).toBeVisible();
  await expect(page.getByText(/Word evidence/i)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Retry word details" }),
  ).toBeVisible();
});
