import { expect, test } from "@playwright/test";

test("reader controls align and passage actions match the mode", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  const second = button("Play passage 2");
  await second.click();
  await expect(button("Pause")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator("audio")
        .evaluate((audio: HTMLAudioElement) => audio.currentTime),
    )
    .toBeGreaterThanOrEqual(3);
  await button("Pause").click();
  const play = (await button("Play").boundingBox())!;
  const seek = (await page.getByLabel("Audio position").boundingBox())!;
  const options = (await button("Playback options").boundingBox())!;
  expect(play.width).toBeGreaterThanOrEqual(48);
  expect(seek.width).toBeGreaterThan(options.width);
  expect(seek.x).toBeGreaterThanOrEqual(play.x + play.width);
  expect(seek.x + seek.width).toBeLessThanOrEqual(options.x);
  await button("Playback options").click();
  const label = page
    .locator("label")
    .filter({ hasText: "Pause after each passage" });
  const check = (await label.getByRole("checkbox").boundingBox())!;
  const text = (await label.locator("span").boundingBox())!;
  expect(check.x + check.width).toBeLessThan(text.x);
  expect(check.y + check.height / 2).toBeGreaterThanOrEqual(text.y);
  expect(check.y + check.height / 2).toBeLessThanOrEqual(text.y + text.height);
  await button("Close Playback options").click();
  await button("Book contents").click();
  const input = (await page.getByLabel("Go to passage").boundingBox())!;
  const go = (await button("Go").boundingBox())!;
  expect(Math.abs(input.y - go.y)).toBeLessThan(2);
  expect(input.x + input.width).toBeLessThan(go.x);
  await button("Close Book contents").click();
  await button("Read").click();
  await button("Open passage 2").click();
  await expect(page.getByRole("dialog", { name: "Passage 2" })).toBeVisible();
});
