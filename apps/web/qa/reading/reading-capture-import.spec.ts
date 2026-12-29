import { test, expect } from "@playwright/test";
test(
  "recorded audio has a separate resumable draft without overwriting " +
    "file import",
  async ({ page }) => {
    await page.goto("/qa/capture-import.html");
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Transcribe and preview" }).click();
    await page.getByLabel("Passage 1 · 0.0s").fill("晴れです。");
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open file import" }).click();
    await expect(
      page.getByRole("heading", { name: "Check the transcript" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(page.getByLabel("Passage 1 · 0.0s")).toHaveValue("晴れです。");
  },
);

test("seeks and stops adjacent passages without losing corrections", async ({
  page,
}, info) => {
  await page.goto("/qa/capture-import.html");
  const press = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await press("Open recorded audio");
  await press("Transcribe and preview");
  const first = page.getByLabel("Passage 1 · 0.0s");
  await first.fill("晴れです。");
  const audio = page.locator("audio");
  const position = () => audio.evaluate((a: HTMLAudioElement) => a.currentTime);
  await expect(audio).toHaveCount(1);
  await press("Play passage 1");
  await expect.poll(position).toBeGreaterThan(0);
  await press("Play passage 2");
  await expect.poll(position).toBeGreaterThanOrEqual(2.4);
  await press("Pause passage 2");
  await expect(page.getByText("Passage 2 · 2.4s – 5.2s")).toBeVisible();
  const slider = page.getByRole("slider", { name: "Seek preview" });
  await slider.focus();
  await slider.press("Home");
  await slider.press("ArrowRight");
  await expect.poll(position).toBeCloseTo(2.41, 1);
  await page.screenshot({ path: info.outputPath("excerpt.png") });
  await page.evaluate(() => {
    document.body.dataset.coast = "light";
  });
  await page.screenshot({ path: info.outputPath("light.png") });
  const controls = page.getByRole("region", { name: "Local preview" });
  expect(await controls.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
  await press("Play preview");
  await expect.poll(position).toBeGreaterThan(2.5);
  await expect.poll(position, { timeout: 9000 }).toBeCloseTo(2.4, 1);
  await expect(audio).toHaveJSProperty("paused", true);
  await press("Play passage 1");
  await press("Stop preview");
  await expect.poll(position).toBe(0);
  await expect(first).toHaveValue("晴れです。");
  await press("Play passage 2");
  await press("Discard draft");
  await expect(audio).toHaveCount(0);
  await press("Keep draft");
  await expect(first).toHaveValue("晴れです。");
});

test("a denied preview can retry and closing releases playback", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
    };
  });
  await page.goto("/qa/capture-import.html");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Open recorded audio").click();
  await button("Transcribe and preview").click();
  await button("Play passage 1").click();
  await expect(page.getByText(/Playback blocked/)).toBeVisible();
  await button("Play passage 1").click();
  await expect(page.locator("audio")).toHaveJSProperty("paused", false);
  await button("Save for later").click();
  await expect(page.locator("audio")).toHaveCount(0);
});
