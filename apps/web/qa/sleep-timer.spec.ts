import { createServer } from "node:http";
import { expect, test, type Locator } from "@playwright/test";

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

// Windows WebKit delegates WAV requests to the native media stack.
// It bypasses page.route and cannot play a WAV blob. Serve the same
// fixture to every engine, scoped to one worker and loopback only.
const wav = silentAudio();
const fixture = createServer((req, res) => {
  if (req.url !== "/timer.wav") {
    res.writeHead(404).end();
    return;
  }
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2]
    ? Math.min(Number(range[2]), wav.length - 1)
    : wav.length - 1;
  if (start > end) {
    res.writeHead(416, { "Content-Range": "bytes */" + wav.length }).end();
    return;
  }
  res.writeHead(range ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Type": "audio/wav",
    "Content-Length": end - start + 1,
    ...(range
      ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` }
      : {}),
  });
  res.end(wav.subarray(start, end + 1));
});

test.beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(0, "127.0.0.1", resolve);
  });
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => {
    fixture.close(() => resolve());
    fixture.closeAllConnections();
  });
});

test.beforeEach(async ({ page }) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname.startsWith("/v2/")) return route.fulfill({ json: {} });
    return route.continue();
  });
  const addr = fixture.address();
  if (!addr || typeof addr === "string") throw new Error("No timer server");
  await page.goto("/qa/?surface=player&timer-fixture=" + addr.port);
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
  const buttons = await page
    .locator(".buttons-row button, .sleep-timer-panel button")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const { height, left, right } = node.getBoundingClientRect();
        return { height, left, right };
      }),
    );
  expect(buttons.length).toBeGreaterThan(6);
  for (const box of buttons) {
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(page.viewportSize()!.width);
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
    .poll(() => page.locator("audio").evaluate((audio) => audio.currentTime))
    .toBeGreaterThan(0);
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
  // The fixture has no capture ID. Its durable resume key uses the ingest
  // namespace, and the stored value is a position record in milliseconds.
  const stoppedMs = await page
    .locator("audio")
    .evaluate((audio) => audio.currentTime * 1000);
  expect(stoppedMs).toBeGreaterThanOrEqual(10_000);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem("savi.pos:ingest:sample-ep2");
        return raw === null ? null : JSON.parse(raw).positionMs;
      }),
    )
    .toBe(Math.round(stoppedMs));
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Space");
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

test("pointer timer actions release playback shortcuts", async ({
  page,
}, info) => {
  const activate = (target: Locator) =>
    info.project.use.hasTouch ? target.tap() : target.click();
  const trigger = page.locator(".sleep-timer-trigger");
  const panel = page.getByRole("group", { name: "Sleep timer options" });
  const audio = page.locator("audio");
  const paused = () => audio.evaluate((el) => el.paused);
  await activate(trigger);
  await activate(page.getByRole("button", { name: "15 min" }));
  await expect(page.locator(".play-btn")).toBeFocused();
  // Seek from the paused start. A second, synthetic seek here can race
  // the real keyboard seek in WebKit's native media pipeline.
  await expect.poll(() => audio.evaluate((el) => el.duration)).toBe(30);
  const settled = () =>
    audio.evaluate((el) => (el.seeking ? -1 : el.currentTime));
  await page.keyboard.press("ArrowRight");
  await expect.poll(settled).toBeCloseTo(8, 1);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(settled).toBeCloseTo(0, 1);
  await page.keyboard.press("Space");
  await expect.poll(paused).toBe(false);
  await expect(panel).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/remaining/);
  await expect
    .poll(() => audio.evaluate((el) => el.currentTime))
    .toBeGreaterThan(0);
  await activate(trigger);
  await activate(page.getByRole("button", { name: "Cancel timer" }));
  await page.keyboard.press("Space");
  await expect.poll(paused).toBe(true);
  await expect(panel).toBeHidden();
  await expect(trigger).toHaveAccessibleName("Sleep timer");
});

test("expiry keeps keyboard focus when Cancel vanishes", async ({ page }) => {
  await page.clock.install();
  const trigger = page.locator(".sleep-timer-trigger");
  await trigger.press("Enter");
  await page.getByRole("button", { name: "5 min", exact: true }).press("Enter");
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await page.getByRole("button", { name: "Cancel timer" }).focus();
  await page.clock.fastForward(300_000);
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});
