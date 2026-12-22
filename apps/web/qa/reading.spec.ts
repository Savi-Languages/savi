import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
});
test("reading library, dictionary, playback and persistent resume fit the viewport", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(
    page.getByRole("heading", { name: "雨上がりの散歩" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("button", { name: "雨 (あめ), known: look up", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "雨", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("noun rain", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Sentence translation" }),
  ).toContainText("The rain stopped.");
  await page
    .getByRole("button", { name: "Update translation", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Selected text translation" }).getByText("rain", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close 雨", exact: true }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByLabel("Pause after each sentence").check();
  await page.getByLabel("Warm night colors").check();
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Continue to next sentence",
      exact: true,
    }),
  ).toBeVisible({ timeout: 7000 });
  const stopped = await page
    .locator("audio")
    .evaluate((el: HTMLAudioElement) => ({
      paused: el.paused,
      time: el.currentTime,
    }));
  expect(stopped.paused).toBe(true);
  expect(stopped.time).toBeCloseTo(3, 1);
  await page
    .getByRole("button", { name: "Continue to next sentence", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((el: HTMLAudioElement) => el.currentTime),
    )
    .toBeGreaterThan(4);
  const sentenceStudy = page.getByRole("group", { name: "Sentence study" });
  await expect(sentenceStudy).toBeVisible({ timeout: 7000 });
  await sentenceStudy
    .getByRole("button", { name: "Study sentence", exact: true })
    .click();
  await page.getByRole("button", { name: "Add bookmark for passage 2", exact: true }).click();
  await page.getByRole("button", { name: "Close Passage 2", exact: true }).click();
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  const passage = page.getByRole("button", { name: "Play passage 25" });
  await expect(passage).toBeVisible();
  await expect(passage).toBeInViewport();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("heading", { name: "Reading", exact: true }),
  ).toBeVisible();
  // Leaving the reader flushes local state first, then syncs in the background.
  await expect.poll(() =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("savi.qa.reading.remote")!)[0].progress.sentence,
    ),
  ).toBeGreaterThanOrEqual(24);
  await page.reload();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(passage).toBeVisible();
  await expect(passage).toBeInViewport();
  await expect(page.locator(".reading-reader")).toHaveClass(/reading-night/);
  await page.getByRole("button", { name: "Book contents" }).click();
  await expect(page.getByRole("button", { name: /2 · 猫/ })).toBeVisible();
});
test("imports text without fabricated audio timing and exports unchanged text", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: "＋ Add a book" }).click();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Short.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("これは私の本です。\n猫がいます。"),
    });
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("heading", { name: "Short" })).toBeVisible();
  await expect(
    page.getByText("Add the audiobook on this device to listen."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play passage 1", exact: true }),
  ).toHaveCount(0);
});

test("word hold seeks without opening a dictionary; original story keeps chapter navigation", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const word = page.getByRole("button", {
    name: "猫 (ねこ), known: look up",
    exact: true,
  });
  const audio = page.locator("audio");
  // A browser may preload metadata alone until the user starts playback.
  await expect(audio).toHaveJSProperty("duration", 12);
  // Use a trusted down/up/click sequence. The hold threshold is 500 ms.
  await word.click({ delay: 650 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() =>
    audio.evaluate((el: HTMLAudioElement) =>
      el.readyState >= el.HAVE_FUTURE_DATA && !el.seeking && !el.paused,
    ),
  ).toBe(true);
  await expect.poll(() =>
    audio.evaluate((el: HTMLAudioElement) => el.currentTime),
  ).toBeGreaterThan(4);
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page
    .getByRole("button", { name: "Read an original Savi short story" })
    .click();
  await expect(
    page.getByRole("heading", { name: "雨の日の手紙", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Book contents", exact: true })
    .click();
  await page
    .getByRole("button", { name: "二 · 駅までの道", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "二 · 駅までの道", exact: true }),
  ).toBeVisible();
});
