import { expect, test } from "@playwright/test";
import { rainLookup } from "../readingLookups";

test("the dictionary sentence card plays its original sentence audio", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();

  const sentenceCard = page.locator(".reading-quote-card");
  const playSentence = sentenceCard.getByRole("button", {
    name: "Play sentence",
    exact: true,
  });
  await expect(playSentence).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("button", {
      name: "Play sentence",
      exact: true,
    }),
  ).toHaveCount(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  await playSentence.click();
  await expect
    .poll(() =>
      page
        .locator("audio")
        .evaluate((audio: HTMLAudioElement) => audio.currentTime),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(
      () =>
        page
          .locator("audio")
          .evaluate((audio: HTMLAudioElement) => audio.paused),
      { timeout: 7_000 },
    )
    .toBe(true);
  await expect
    .poll(() =>
      page
        .locator("audio")
        .evaluate((audio: HTMLAudioElement) => audio.currentTime),
    )
    .toBeCloseTo(3.2, 1);
});
