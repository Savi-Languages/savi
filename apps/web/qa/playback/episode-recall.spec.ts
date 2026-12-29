import { expect, test } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";

test("plays the sampled audio before revealing the reading cue", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?wordDialog=episode&ankiFilePreview&httpAudio",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  await button("Player settings").click();
  await button("Episode recall").click();
  const dialog = page.getByRole("dialog", { name: "Episode recall" });
  await dialog.getByText("Start recall check").click();
  const yes = dialog.getByRole("button", { name: "Yes" });
  await expect(yes).toBeDisabled();
  await dialog.getByText("Play original audio").click();
  const audio = page.locator("audio").first();
  await waitForAudioProgress(audio);
  await expect(yes).toBeEnabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await expect
    .poll(() =>
      audio.evaluate(
        (e: HTMLAudioElement) => e.paused && Math.abs(e.currentTime - 1) < 0.3,
      ),
    )
    .toBe(true);
  await dialog.getByText("Not yet", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toContainText("猫");
  await yes.click();
  await expect(dialog.getByText("Line 2 · listening")).toBeVisible();
  await expect(yes).toBeDisabled();
  await dialog.getByText("Play original audio").click();
  await waitForAudioProgress(audio, 2);
  await expect(yes).toBeEnabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await expect
    .poll(() =>
      audio.evaluate(
        (e: HTMLAudioElement) =>
          e.paused && Math.abs(e.currentTime - 3.5) < 0.3,
      ),
    )
    .toBe(true);
  await yes.click();
  await expect(dialog.getByText("Line 2 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toContainText("雨");
  await yes.click();
  await expect(dialog.getByText(/listening · 1 of 2/)).toBeVisible();
  await expect(dialog.getByText(/reading · 2 of 2/)).toBeVisible();
  await dialog.getByText(/Replay line 1/).click();
  await expect
    .poll(() =>
      audio.evaluate(
        (e: HTMLAudioElement) => e.paused && Math.abs(e.currentTime - 1) < 0.3,
      ),
    )
    .toBe(true);
});

test("recall hides the cue and resumes a skipped stage", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html?wordDialog=episode&ankiFilePreview");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Listen").click();
  const open = async () => {
    await btn("Player settings").click();
    await btn("Episode recall").click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Episode recall" });
  await dialog.getByText("Start recall check").click();
  await expect(dialog.getByText("Yes")).toBeDisabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await dialog.getByText("Skip", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await open();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.getByText("Yes")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("recall.png") });
  await dialog.getByText("Not yet", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toHaveCount(0);
});
