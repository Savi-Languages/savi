import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const help = "Player help and recent alerts";

// Use the installed popup and its storage in a disposable browser.
export async function recoveryAlerts(page, expect) {
  const initial = page.viewportSize();
  for (const [themeType, width] of [
    ["light", 390],
    ["dark", 1160],
  ]) {
    await page.setViewportSize({ width, height: 760 });
    const manifestVersion = await page.evaluate(async (themeType) => {
      const now = Date.now();
      await chrome.storage.local.set({
        themeType,
        "soak.problem.subtitles": now,
        "soak.problem.capture": now - 1,
        "soak.problem.dictionary": now - 2,
        "soak.problem.connection": now - 3,
        "soak.problem.save": now - 4,
        "soak.problem.private-file.srt": now,
        "soak.clip.synthetic": { id: 1 },
        "test.queue": [1, 2],
      });
      return chrome.runtime.getManifest().version;
    }, themeType);
    await page.reload();
    await page.bringToFront();
    await button(page, help).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: help });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(".srt, .ass, .vtt, .sup, .dfxp, .ttml2");
    for (const name of [
      "Open track picker",
      "Check recording status",
      "Open dictionaries",
      "Open connection settings",
      "Open clip notes",
    ]) {
      await expect(button(dialog, name)).toBeVisible();
    }
    const preview = dialog.locator("pre");
    assert.deepEqual(JSON.parse(await preview.innerText()), {
      version: manifestVersion,
      categories: ["capture", "subtitles", "dictionary", "connection", "save"],
    });
    assert.ok(
      await dialog.evaluate(
        (d) =>
          d.scrollWidth <= d.clientWidth + 1 &&
          [...d.querySelectorAll("button,pre")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      ),
    );
    await button(dialog, "Close").click();
    await expect(dialog).toHaveCount(0);
    await button(page, help).click();
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error("denied");
          },
        },
      }),
    );
    await button(dialog, "Copy report").click();
    await expect(dialog).toContainText("Clipboard unavailable");
    await expect(dialog.getByText(/Clipboard unavailable/)).toBeInViewport({
      ratio: 1,
    });
    await expect(preview).toContainText("subtitles");
    await button(dialog, "Dismiss subtitles").click();
    await expect(preview).not.toContainText("subtitles");
    await button(dialog, "Dismiss all alerts").click();
    await expect(dialog).toContainText("No recent alerts.");
    await button(dialog, "Close").click();
    assert.deepEqual(
      await page.evaluate(() =>
        chrome.storage.local.get(["soak.clip.synthetic", "test.queue"]),
      ),
      {
        "soak.clip.synthetic": { id: 1 },
        "test.queue": [1, 2],
      },
    );
    console.log(
      "Verified installed popup keyboard, alert dismissal and denied copy",
      themeType,
      width,
    );
  }
  await page.evaluate(async () => {
    await chrome.storage.local.remove([
      "soak.problem.private-file.srt",
      "soak.clip.synthetic",
      "test.queue",
    ]);
    await chrome.storage.local.set({ themeType: "light" });
  });
  await page.setViewportSize(initial);
}

// Ten seconds of silent PCM exercise the real media decoder.
export function silence() {
  const length = 80000;
  const wav = Buffer.alloc(44 + length, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(length + 36, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(length, 40);
  return wav;
}

const origin = "https://resume-fixture.test";
const src = origin + "/synthetic.wav";
export async function studyVideo(context, popup, expect) {
  const video = await context.newPage();
  const bytes = silence();
  await video.route(origin + "/**", (route) => {
    if (route.request().url() !== src)
      return route.fulfill({
        contentType: "text/html",
        body:
          "<!doctype html><title>Study</title><video muted controls " +
          'width="640" height="360" preload="auto" src="/synthetic.wav">' +
          "</video>",
      });
    const range = route
      .request()
      .headers()
      .range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = Number(range?.[1] || 0);
    const end = Math.min(
      bytes.length - 1,
      Number(range?.[2] || bytes.length - 1),
    );
    const headers = { "accept-ranges": "bytes" };
    if (range)
      headers["content-range"] = `bytes ${start}-${end}/${bytes.length}`;
    return route.fulfill({
      contentType: "audio/wav",
      status: range ? 206 : 200,
      headers,
      body: bytes.subarray(start, end + 1),
    });
  });
  const media = video.locator("video");
  const load = async (text) => {
    await video.goto(origin + "/watch");
    await video.bringToFront();
    await video.waitForFunction(
      () => document.querySelector("video")?.readyState === 4,
    );
    const tab = await popup.evaluate(
      async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
    );
    const registered = async (synced) =>
      popup.evaluate(
        async ({ src, tab, synced }) => {
          const { tabRegistryVideoElements: entries } =
            await chrome.storage.session.get("tabRegistryVideoElements");
          const item = entries?.[tab + ":" + src];
          return !!(item?.subscribed && (!synced || item.loadedSubtitles));
        },
        { src, tab, synced },
      );
    await expect.poll(() => registered(false), { timeout: 15000 }).toBe(true);
    await popup.evaluate(
      async ({ tab, src, text }) => {
        const value = [text, "synthetic translation"].map((cue, index) => ({
          text: cue,
          index,
          track: index,
          start: 5000,
          end: 6000,
          originalStart: 5000,
          originalEnd: 6000,
        }));
        await chrome.tabs
          .sendMessage(tab, {
            sender: "asbplayer-extension-to-video",
            src,
            message: {
              command: "subtitles",
              names: ["first.vtt", "translation.vtt"],
              value,
            },
          })
          .catch(() => {});
      },
      { tab, src, text },
    );
    await expect.poll(() => registered(true), { timeout: 15000 }).toBe(true);
  };
  return { video, media, load };
}

// Simulate a pending version, then actually stop and restart Chromium and the
// unpacked extension. Never request an update or use the developer's profile.
export async function updateRecovery(chromium, options, expect) {
  const profile = await mkdtemp(join(tmpdir(), "savi-extension-update-"));
  try {
    for (const reopening of [false, true]) {
      const context = await chromium.launchPersistentContext(profile, options);
      try {
        context.setDefaultTimeout(20000);
        await context.route(/^https?:/, (route) => route.abort());
        const worker =
          context.serviceWorkers()[0] ??
          (await context.waitForEvent("serviceworker"));
        const page = await context.newPage();
        await page.goto(new URL("/popup-ui.html", worker.url()).href);
        await button(page, help).waitFor();
        if (!reopening) {
          await page.evaluate(() =>
            chrome.storage.local.set({
              "soak.update.pending": {
                from: chrome.runtime.getManifest().version,
                to: "99.0.1",
              },
            }),
          );
          await button(page, "Later").click();
          await expect(button(page, "Show deferred update")).toBeVisible();
          await page.reload();
          await button(page, "Show deferred update").click();
          await button(page, "Save position for update").click();
          await expect(page.getByText(/Could not save\./)).toBeVisible();
        }
        const { video, media, load } = await studyVideo(context, page, expect);
        const position = () =>
          page.evaluate(
            async () =>
              (await chrome.storage.local.get("soak.update.position"))[
                "soak.update.position"
              ]?.guest ?? null,
          );
        // A real popup leaves the video as the active tab. Keep our test page
        // in the background when invoking the same popup buttons.
        const invoke = async (name) => {
          await video.bringToFront();
          await button(page, name).evaluate((el) => el.click());
        };
        const cue = "first synthetic cue";
        if (!reopening) {
          await load(cue);
          await media.evaluate((v) => {
            v.currentTime = 5.421;
          });
          await video.waitForFunction(
            () => !document.querySelector("video").seeking,
          );
          await invoke("Save position for update");
          await expect.poll(position, { timeout: 12000 }).not.toBeNull();
          const checkpoint = await position();
          assert.deepEqual(Object.keys(checkpoint).sort(), [
            "fingerprint",
            "salt",
            "savedAt",
            "seconds",
          ]);
          assert.ok(Math.abs(checkpoint.seconds - 5.421) < 0.001);
          assert.doesNotMatch(
            JSON.stringify(checkpoint),
            /synthetic|vtt|resume-fixture/,
          );
          console.log(
            "Deferred a pending version and saved the paused video position",
          );
        } else {
          await expect(button(page, "Restore position")).toBeVisible();
          await load("different synthetic cue");
          await invoke("Restore position");
          await expect(page.getByText(/Could not restore\./)).toBeVisible();
          assert.equal(await media.evaluate((v) => v.currentTime), 0);
          assert.ok(await position());
          await load(cue);
          await invoke("Restore position");
          await expect(
            page.getByText("Position restored.", { exact: true }),
          ).toBeVisible({ timeout: 12000 });
          assert.equal(await position(), null);
          const { paused, time } = await media.evaluate((v) => ({
            paused: v.paused,
            time: v.currentTime,
          }));
          assert.equal(paused, true);
          assert.ok(Math.abs(time - 5.421) < 0.01);
          console.log(
            "Restarted, rejected a changed track and restored the match once",
            time,
          );
        }
        await video.close();
      } finally {
        await context.close();
      }
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
