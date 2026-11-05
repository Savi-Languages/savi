import { expect, test } from "@playwright/test";

// A local PCM fixture exercises the real HTMLAudioElement and PlayerView's
// pause handler, including position persistence. No account or provider I/O.
function silentAudio() {
  const dataSize = 8_000 * 2 * 30;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

test.beforeEach(async ({ page }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname.endsWith("/audio")) {
      const wav = silentAudio();
      const range = /^bytes=(\d+)-(\d*)$/.exec(
        route.request().headers().range ?? "",
      );
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2]
        ? Math.min(Number(range[2]), wav.length - 1)
        : wav.length - 1;
      return route.fulfill({
        status: range ? 206 : 200,
        contentType: "audio/wav",
        headers: {
          "Accept-Ranges": "bytes",
          ...(range
            ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` }
            : {}),
        },
        body: wav.subarray(start, end + 1),
      });
    }
    if (url.pathname.startsWith("/v2/")) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto("/qa/?surface=player");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
});

test("timer fits the player, can be changed and cancelled", async ({
  page,
}, info) => {
  await page.getByRole("button", { name: "Sleep timer", exact: true }).click();
  const options = page.getByRole("group", { name: "Sleep timer options" });
  await expect(options).toBeVisible();
  await page.screenshot({
    path: info.outputPath("sleep-timer-options.png"),
    fullPage: true,
  });
  const bounds = await options.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  for (const button of await page
    .locator(".buttons-row button, .sleep-timer-panel button")
    .all()) {
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await page.getByRole("button", { name: "15 min", exact: true }).click();
  const timer = page.getByRole("button", {
    name: /Sleep timer: 1[45]:\d\d remaining/,
  });
  await expect(timer).toBeVisible();
  await timer.click();
  await page.getByRole("button", { name: "30 min", exact: true }).click();
  await page
    .getByRole("button", { name: /Sleep timer: (30:00|29:\d\d) remaining/ })
    .click();
  await page.getByRole("button", { name: "Cancel timer" }).click();
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
});

test("expiry pauses real playback and permits deliberate resuming", async ({
  page,
}) => {
  await page.clock.install();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => !audio.paused))
    .toBe(true);
  await page.locator("audio").evaluate((audio) => {
    audio.currentTime = 10;
  });
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.currentTime))
    .toBeGreaterThanOrEqual(10);
  await page.getByRole("button", { name: "Sleep timer", exact: true }).click();
  await page.getByRole("button", { name: "5 min", exact: true }).click();
  await page.clock.fastForward(300_000);
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.paused))
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Sleep timer finished");
  await expect
    .poll(() =>
      page.evaluate(() =>
        Number(localStorage.getItem("savi.pos:qa-account:sample-ep2")),
      ),
    )
    .toBeGreaterThanOrEqual(10_000);
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => !audio.paused))
    .toBe(true);
});

test("keyboard activation of timer controls never toggles playback", async ({
  page,
}) => {
  const trigger = page.getByRole("button", {
    name: "Sleep timer",
    exact: true,
  });
  await trigger.focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("group", { name: "Sleep timer options" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "15 min", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("button", { name: /Sleep timer: / }),
  ).toBeFocused();
  await expect
    .poll(() => page.locator("audio").evaluate((audio) => audio.paused))
    .toBe(true);
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("group", { name: "Sleep timer options" }),
  ).toBeHidden();
});
