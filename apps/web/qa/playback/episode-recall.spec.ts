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
  await expect(dialog.locator("[lang],mark")).toHaveCount(0);
  await dialog.getByText("Show text for line 1").press("Enter");
  await expect(dialog.locator("[lang]")).toContainText("猫");
  await expect(dialog.getByText(/雨/)).toHaveCount(0);
  await dialog.getByText(/Replay line 1/).click();
  await expect(dialog.locator("[lang],mark")).toHaveCount(0);
  await expect.poll(() => audio.evaluate(stoppedAt, 1)).toBe(true);
  await expect(dialog.getByText(/listening · 1 of 2/)).toBeVisible();
  await expect(dialog.getByText(/reading · 2 of 2/)).toBeVisible();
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

test("compares a saved first view after two days of word review", async ({
  page,
}, info) => {
  await page.addInitScript((dark) => {
    localStorage.setItem("soak.appearance", dark ? "dark" : "light");
  }, info.project.name === "desktop");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const at = Date.UTC(2026, 0, 6, 12);
  const dialog = page.getByRole("dialog", { name: "Episode recall" });
  const open = async (phase: string) => {
    await page.goto(
      "/qa/reading.html?wordDialog=episode&ankiFilePreview&recallPractice=" +
        phase,
    );
    for (const name of ["Listen", "Player settings", "Episode recall"]) {
      await page.getByRole("button", { name, exact: true }).click();
    }
  };
  await page.clock.setFixedTime(at);
  await open("before");
  await expect(dialog.getByText(/reading · 17% → 17%/)).toBeVisible();
  await page.clock.setFixedTime(at + 2 * 86_400_000);
  await open("after");
  await expect(dialog.getByText(/reading · 17% → 64%/)).toBeVisible();
  await expect(dialog.getByText(/猫/)).toHaveCount(0);
  await dialog.getByText("Start recall check").press("Enter");
  for (const n of [1, 2]) {
    await expect(dialog.getByText("Line " + n + " · listening")).toBeVisible();
    await expect(dialog.locator("[lang]")).toHaveCount(0);
    await dialog.getByText("Skip", { exact: true }).press("Enter");
    await expect(dialog.getByText("Line " + n + " · reading")).toBeVisible();
    await dialog.getByText("Yes", { exact: true }).press("Enter");
  }
  await expect(dialog.getByText(/listening · No answers/)).toBeVisible();
  await expect(dialog.getByText(/reading · 2 of 2 after 2 days/)).toBeVisible();
  await expect(dialog.getByText(/small sample/)).toBeVisible();
  const first = dialog.getByRole("article").first();
  await expect(first.getByText(/reading · 17% → 64%/)).toBeVisible();
  await expect(dialog.getByText(/Synthetic · 海辺|猫|雨/)).toHaveCount(0);
  await expect(dialog.locator("[lang],mark")).toHaveCount(0);
  await first.getByText("Show text for line 1").press("Enter");
  await expect(first.locator("mark")).toHaveText("猫");
  await first.getByText("Find practice examples").press("Enter");
  const example = first.getByRole("button", { name: "猫 · cat" });
  await expect(example).toBeVisible();
  await expect(dialog.getByText(/Synthetic · 海辺/)).toBeVisible();
  const section = dialog.locator(".coast-recall");
  expect(
    await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("comparison.png") });
  await example.press("Enter");
  const history = page.getByRole("dialog", { name: "Encounter history" });
  await expect(history.getByText(/Practice book/)).toBeVisible();
  await expect(history.getByRole("button", { name: "Read" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog.getByText(/Replay line 1/)).toBeVisible();
  await first.getByText("Hide text for line 1").press("Enter");
  await expect(dialog.getByText(/Synthetic · 海辺|猫|雨|cat/)).toHaveCount(0);
  await expect(example).toHaveCount(0);
  await expect(dialog.locator("[lang],mark")).toHaveCount(0);
  await expect(dialog.getByText("reading · 2 of 2 after 2 days")).toBeVisible();
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("hidden.png") });
});
