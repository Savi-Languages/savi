import { expect, test } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";

// WebKit can report the pause before it lands the correction seek. Check the
// final boundary before starting the next preview on the same audio element.
function stoppedAt(e: HTMLAudioElement, end: number) {
  return (
    e.paused &&
    !e.seeking &&
    e.readyState >= 2 &&
    Math.abs(e.currentTime - end) < 0.3
  );
}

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
  const audio = page.locator("audio").first();
  const events: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("Recall audio: ")) events.push(text);
  });
  await audio.evaluate((node: HTMLAudioElement) => {
    const log = ({ type }: Event) => {
      const { currentTime, paused, seeking, readyState, duration } = node;
      const state = {
        type, currentTime, paused, seeking, readyState, duration,
        error: node.error?.code,
      };
      console.debug("Recall audio: " + JSON.stringify(state));
    };
    for (const name of [
      "play", "playing", "seeking", "seeked", "pause", "error", "waiting",
      "ended",
    ])
      node.addEventListener(name, log);
  });
  const playCue = async (start: number) => {
    await dialog.getByText("Play original audio").click();
    try {
      await waitForAudioProgress(audio, start);
    } catch (error) {
      console.error(events.slice(-30).join("\n"));
      throw error;
    }
  };
  await playCue(0);
  await expect(yes).toBeEnabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await expect.poll(() => audio.evaluate(stoppedAt, 1)).toBe(true);
  await dialog.getByText("Not yet", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toContainText("猫");
  await yes.click();
  await expect(dialog.getByText("Line 2 · listening")).toBeVisible();
  await expect(yes).toBeDisabled();
  await playCue(2);
  await expect(yes).toBeEnabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await expect.poll(() => audio.evaluate(stoppedAt, 3.5)).toBe(true);
  await yes.click();
  await expect(dialog.getByText("Line 2 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toContainText("雨");
  await yes.click();
  await expect(dialog.getByText(/listening · 1 of 2/)).toBeVisible();
  await expect(dialog.getByText(/reading · 2 of 2/)).toBeVisible();
  await dialog.getByText(/Replay line 1/).click();
  await expect.poll(() => audio.evaluate(stoppedAt, 1)).toBe(true);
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

test("a resolved play request alone cannot unlock a listening grade", async ({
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
  const audio = page.locator("audio").first();
  // Acknowledgement with no frames. Restore the real method for retry.
  await audio.evaluate((node: HTMLAudioElement) => {
    const play = node.play;
    node.play = async () => {
      node.play = play;
      node.dataset.stalled = "yes";
    };
  });
  const replay = dialog.getByText("Play original audio");
  await replay.click();
  await expect(audio).toHaveAttribute("data-stalled", "yes");
  await expect(dialog.getByText(/Waiting for audio/)).toBeVisible();
  await expect(dialog.getByText("Yes", { exact: true })).toBeDisabled();
  await expect(dialog.getByText("Not yet", { exact: true })).toBeDisabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await replay.click();
  await waitForAudioProgress(audio, 0);
  await expect(dialog.getByText("Yes", { exact: true })).toBeEnabled();
  await expect(dialog.getByText(/Waiting for audio/)).toHaveCount(0);
  await expect.poll(() => audio.evaluate(stoppedAt, 1)).toBe(true);
  await expect(dialog.locator("[lang]")).toHaveCount(0);
});
