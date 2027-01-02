import { expect, test } from "@playwright/test";

test("Listen opens sentence study in place and preserves the cue", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library&coastListen");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Home" }).click();
  await page.locator(".continueHero strong").click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const options = button("Book options");
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await options.click();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  const tools = page.getByRole("dialog");
  await expect(
    tools.getByRole("button", { name: "Book contents" }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await button("Listen").click();
  const seek = page.locator(".reader-timeline input");
  await expect(seek).toHaveAttribute("max", "37000");
  await seek.press("Home");
  const study = button("Study sentence");
  await expect(study).toBeVisible();
  await study.press("Enter");
  const sentence = page.locator('dialog[data-reader="sentence"]');
  await expect(sentence).toContainText("夕暮れ");
  await sentence.getByRole("button", { name: "Show translation" }).click();
  await expect(
    sentence.getByRole("region", {
      name: "Sentence translation",
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(study).toBeFocused();
  await expect(seek).toHaveValue("0");
  await button("Playback options").click();
  const repeat = page.getByRole("group", { name: "Plays per passage" });
  const modes = repeat.getByRole("button");
  await expect(modes).toHaveCount(4);
  const bounds = await modes.evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().toJSON()),
  );
  for (const rect of bounds) {
    expect(rect.top).toEqual(bounds[0].top);
    expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(44);
  }
  await repeat.getByRole("button", { name: "5×" }).click();
  await expect(repeat).toContainText("5×");
  await expect(tools).toContainText("5 times, then move on");
  await page.keyboard.press("Escape");
  await button("Read").click();
  await expect(button("Open passage 1")).toBeVisible();
});

test("Episode listening shares the timed word and sentence tools", async ({
  page,
}) => {
  await page.goto("/qa/?surface=player&cueGaps");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  const caption = page.locator(".coast-listen-copy");
  const word = caption.getByRole("button", { name: "弁護士" });
  const study = caption.getByRole("button", { name: "Study sentence" });
  await word.click();
  await expect(page.locator('dialog[data-reader="word"]')).toContainText(
    "弁護士",
  );
  await page.keyboard.press("Escape");
  await expect(word).toBeFocused();
  await study.click();
  const sheet = page.locator('dialog[data-reader="sentence"]');
  await expect(sheet).toContainText("弁護士");
  await expect(
    sheet.getByRole("button", { name: "Play sentence" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(study).toBeFocused();
  await expect(button("Listen")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".reader-timeline input")).toHaveValue("0");
});

test("Sentence replay is available without word annotations", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto("/qa/?surface=player&cueGaps");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  const caption = page.locator(".coast-listen-copy");
  const study = caption.getByRole("button", { name: "Study sentence" });
  await expect(study).toBeInViewport({ ratio: 0.99 });
  await button("Player settings").click();
  await page.getByText("Transcript display", { exact: true }).click();
  const tools = page.getByRole("switch", { name: "Word tools" });
  await expect(tools).toBeChecked();
  await tools.click();
  await expect(tools).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(caption.getByRole("button", { name: "弁護士" })).toHaveCount(0);
  await expect(caption).toContainText("弁護士");
  await study.click();
  const audio = page.locator("audio").first();
  await audio.evaluate((el: HTMLAudioElement) => {
    el.addEventListener(
      "playing",
      () => {
        el.dataset.preview = "started";
      },
      { once: true },
    );
  });
  await button("Play sentence").click();
  await expect(audio).toHaveAttribute("data-preview", "started", {
    timeout: 20_000,
  });
  await expect(audio).toHaveJSProperty("paused", true, { timeout: 15_000 });
  const end = await audio.evaluate((el: HTMLAudioElement) => el.currentTime);
  expect(end).toBeGreaterThanOrEqual(4.8);
  expect(end).toBeLessThan(6);
  await page.keyboard.press("Escape");
  await expect(study).toBeFocused();
});

test("Reading and listening keep their own text sizes", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&coastListen");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Home" }).click();
  await page.locator(".continueHero strong").click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Book options").click();
  await button("Reader settings").click();
  await page.getByLabel("Reading text size").selectOption("24");
  await page.getByLabel("Listening text size").selectOption("16");
  await page.keyboard.press("Escape");
  const paper = page.locator(".reading-paper");
  await expect(paper).toHaveCSS("--reading-font", "24px");
  await button("Listen").click();
  await expect
    .soft(page.locator(".coast-listen-copy > p").first())
    .toHaveCSS("font-size", "16px");
  await expect(paper).toHaveCSS("--reading-font", "24px");
  await button("Read").click();
  await expect(paper).toHaveCSS("--reading-font", "24px");
});
