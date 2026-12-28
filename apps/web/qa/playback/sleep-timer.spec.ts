import { createServer } from "node:http";
import { expect, test, type Locator } from "@playwright/test";

import { servePlayerAudio, silentAudio, usesPlayerAudio } from "../playerAudio";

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
    if (usesPlayerAudio(url)) return servePlayerAudio(route);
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
        const raw = localStorage.getItem(
          "savi.pos.u:qa-account:ingest:sample-ep2",
        );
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

test("a preview stays silent until a real playback gesture", async ({
  page,
}, info) => {
  const url = new URL(page.url());
  url.searchParams.set("takeover", "1");
  await page.goto(url.href);
  const activate = (target: Locator) =>
    info.project.use.hasTouch ? target.tap() : target.click();

  await activate(page.locator(".play-btn"));
  const audio = page.locator("audio");
  await expect
    .poll(() => audio.evaluate((a) => a.currentTime))
    .toBeGreaterThan(0);
  await activate(page.getByRole("button", { name: "Open preview" }));
  await expect(audio).toHaveCount(2);
  const owner = audio.first();
  const preview = audio.last();
  expect(await owner.evaluate((a) => a.paused)).toBe(false);
  await expect(preview).not.toHaveAttribute("src", /.+/);

  await activate(page.getByRole("button", { name: "Player settings" }));
  await activate(page.getByRole("button", { name: "Study report" }));
  const report = page.locator(".overlay.above-player");
  await expect(
    report.getByRole("heading", { name: "Study report", exact: true }),
  ).toBeVisible();
  const mini = page.getByRole("button", { name: "Open the player" });
  await expect(mini).toBeVisible();
  const reportBounds = (await report.boundingBox())!;
  const miniBounds = (await mini.boundingBox())!;
  expect(reportBounds.y + reportBounds.height).toBeLessThan(miniBounds.y);
  await expect(audio).toHaveCount(2);
  expect(await owner.evaluate((a) => a.paused)).toBe(false);
  await expect(preview).not.toHaveAttribute("src", /.+/);
  await activate(report.getByRole("button", { name: "Back to player" }));

  await activate(page.getByRole("button", { name: "Next line" }));
  await expect(page.getByRole("slider", { name: "Seek" })).toHaveValue("8000");
  const promoted = await preview.elementHandle();
  await activate(page.locator(".play-btn"));
  await expect(audio).toHaveCount(1);
  expect(
    await audio.evaluate((node, original) => node === original, promoted),
  ).toBe(true);
  await expect
    .poll(() => audio.evaluate((a) => a.currentTime))
    .toBeGreaterThanOrEqual(8);
  expect(await audio.evaluate((a) => a.paused)).toBe(false);
});
