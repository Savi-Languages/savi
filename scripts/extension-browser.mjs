import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkWorkspace } from "./guard.mjs";
import { captions, translationPreference } from "./extension-captions.mjs";
import { recoveryAlerts, updateRecovery } from "./extension-recovery.mjs";
import { clipEditor, savedClipProfile } from "./extension-clips.mjs";
import { subtitleReadings } from "./extension-readings.mjs";
import { extensionStats } from "./extension-stats.mjs";

checkWorkspace();
const web = createRequire(resolve("apps/web/package.json"));
const { chromium, expect } = web("@playwright/test");
const build = resolve("apps/extension/.output/chrome-mv3");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const pages = json("apps/extension/src/pages.json").pages;
const expected = pages.map(({ key }) => key + ".ico").sort();
const packaged = readdirSync(join(build, "page-favicons"));
for (const file of expected) assert.ok(packaged.includes(file), file);
const spotify = resolve("apps/extension/qa/spotify");
execFileSync(process.execPath, ["qa/spotify/build.mjs"], {
  cwd: resolve("apps/extension"),
});

async function sites(page) {
  await page.locator("#streaming-video-panel").waitFor();
  const rows = page.getByRole("row");
  await expect(rows).toHaveCount(expected.length, { timeout: 15000 });
  const icons = await rows.evaluateAll(async (rows) => {
    return Promise.all(
      rows.map(async (row) => {
        const image = new Image();
        const css = getComputedStyle(row.querySelector("td")).backgroundImage;
        image.src = css.match(/^url\("(.+)"\)$/)[1];
        await image.decode();
        return new URL(image.src).pathname.split("/").pop();
      }),
    );
  });
  assert.deepEqual(icons.sort(), expected);
  console.log("Decoded", icons.length, "site icons in Streaming Video");
}

async function expectImportedTheme(page, step) {
  const panel = page.locator("#misc-settings-panel");
  const light = panel.getByRole("radio", { name: "Light", exact: true });
  await expect(panel).toBeVisible();
  await expect(light)
    .toBeChecked()
    .catch(async (error) => {
      // Keep the diagnostic limited to synthetic yes/no values.
      const state = await page.evaluate(async () => {
        const saved = await chrome.storage.local.get(["tabName", "themeType"]);
        const radio = document.querySelector(
          '#misc-settings-panel input[type="radio"][value="light"]',
        );
        return {
          storedTheme: saved.themeType === "light",
          storedName: saved.tabName === "My study tab",
          checked: radio?.checked,
          initiallyChecked: radio?.defaultChecked,
        };
      });
      console.error("Theme check", step, state);
      throw error;
    });
  const stored = await page.evaluate(() =>
    chrome.storage.local.get(["tabName", "themeType"]),
  );
  assert.equal(stored.tabName, "My study tab");
  assert.equal(stored.themeType, "light");
}

async function roundTrip(page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Settings" }).click();
  const file = await download;
  assert.match(file.suggestedFilename(), /^savi-settings-.*\.json$/);
  const data = json(await file.path());
  assert.equal(data.tabName, "Savi");
  assert.ok(data.keyBindSet.toggleAsbplayerSubtitleTrack1);
  assert.ok(!("streamingPages" in data));

  // Simulate a previous installation with a custom tab label.
  data.tabName = "My study tab";
  data.themeType = "light";
  const input = page.locator("#misc-settings-panel input[type=file]");
  await input.setInputFiles({
    name: "asbplayer-settings-old.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await page.waitForFunction(async () => {
    const settings = await chrome.storage.local.get(["tabName", "themeType"]);
    return (
      settings.tabName === "My study tab" && settings.themeType === "light"
    );
  });
  await expectImportedTheme(page, "after import");
  await page.reload();
  await expectImportedTheme(page, "after reload");
  const fresh = await page.context().newPage();
  try {
    await fresh.goto(page.url());
    await expectImportedTheme(fresh, "reopened options");
  } finally {
    await fresh.close();
  }
  console.log("Exported settings and imported a legacy file after editing");
}

async function tutorial(page, lang) {
  const strings = json(join(build, "asbplayer-locales", lang + ".json"));
  await page.locator("main button").last().click();
  await page.getByRole("button", { name: strings.action.gotIt }).waitFor();
  const text = await page.locator("body").innerText();
  assert.match(text, /Savi/);
  assert.doesNotMatch(text, /asbplayer/i);
  const video = page.locator("video");
  await video.waitFor();
  await page.waitForFunction(() => document.querySelector("video")?.duration);
  const brand = await page
    .getByText("savi", { exact: true })
    .first()
    .boundingBox();
  const frame = await video.boundingBox();
  assert.ok(frame.y >= brand.y + brand.height, "Video covers Savi header");
  const confirm = page.getByRole("button", { name: strings.action.gotIt });
  if (page.viewportSize().width < 600) {
    const action = await confirm.boundingBox();
    assert.ok(action.y >= frame.y + frame.height, "Hint covers video");
  }
  const track = await page.evaluate(() => {
    let result;
    document.addEventListener(
      "asbplayer-synced-data",
      (event) => {
        result = event.detail;
      },
      { once: true },
    );
    document.dispatchEvent(new CustomEvent("asbplayer-get-synced-data"));
    return result;
  });
  assert.equal(track?.basename, "Savi Tutorial");
  assert.equal(track.subtitles[0].label, "Savi Tutorial");
  assert.equal(track.subtitles[0].url, "/assets/tutorial.srt");
  const info = await page.evaluate(async () => {
    const video = document.querySelector("video");
    video.muted = true;
    await video.play();
    const captions = await (await fetch("/assets/tutorial.srt")).text();
    return { captions, duration: video.duration };
  });
  assert.doesNotMatch(info.captions, /asbplayer/i);
  const times = info.captions.match(/\d\d:\d\d:\d\d,\d{3}/g);
  assert.equal(times.length, 6);
  let last = -1;
  for (const time of times) {
    const [h, m, s, ms] = time.split(/[:,]/).map(Number);
    const seconds = 3600 * h + 60 * m + s + ms / 1000;
    assert.ok(seconds > last && seconds <= info.duration);
    last = seconds;
  }
  await page.waitForFunction(
    () => document.querySelector("video").currentTime > 0,
  );
  await video.evaluate((v) => v.pause());
  await confirm.click();
  await page.getByRole("dialog").waitFor();
  assert.doesNotMatch(await page.getByRole("dialog").innerText(), /asbplayer/i);
  console.log("Tutorial copy and playback", lang, info.duration);
}

async function spotifyReading(page) {
  await page.goto(pathToFileURL(join(spotify, "index.html")).href, {
    waitUntil: "domcontentloaded",
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator("[data-savi-spotify-line]").first().waitFor();
  await button("Preview word hover").click();
  await page.getByRole("button", { name: /Add to Anki/ }).waitFor();
  await expect(page.locator("body")).toContainText("travel");
  const event = JSON.parse(await page.locator("#events").textContent());
  assert.equal(event.command, "savi-dict");
  assert.equal(event.term, "旅行");
  await button("Toggle native transcript").click();
  const caption = page.locator("[data-savi-spotify-caption]");
  await expect(caption).toBeVisible();
  await expect(caption).toContainText("今日は旅行です。");
  await page.locator("audio").evaluate((audio) => {
    audio.currentTime = 22;
  });
  await expect(caption).toContainText("パリはきれいです。");
  await button("Toggle native transcript").click();
  await expect(caption).toBeHidden();
  console.log("Spotify fixture dictionary, seek and caption fallback");
}

async function preferences(page) {
  const toggle = page.locator("input[type=checkbox]");
  await expect(toggle).toBeChecked();
  await toggle.focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(
    async () =>
      (await chrome.storage.local.get("pauseOnHoverMode")).pauseOnHoverMode ===
      0,
  );
  await page.reload();
  await expect(toggle).not.toBeChecked();
  console.log("Saved hover-pause preference with the keyboard");
}

async function panel(page) {
  const title = page.getByRole("heading", { name: "Start with a story." });
  await title.waitFor();
  const stats = page.getByRole("button", { name: "Personal stats" });
  await stats.click();
  await expect(page.getByText("Sign in to see personal stats.")).toBeVisible();
  await stats.click();
  await page.getByRole("button", { name: /^Clip history · 0$/ }).click();
  const empty = page.getByText("Mining history is empty.");
  await expect(empty).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(empty).toBeHidden();
  await title.waitFor();
  console.log("Checked signed-out stats and opened and closed clip history");
}

const options = {
  channel: "chromium",
  headless: true,
  reducedMotion: "reduce",
  viewport: { width: 1160, height: 810 },
  args: [
    "--disable-extensions-except=" + build,
    "--load-extension=" + build,
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND",
  ],
};
const context = await chromium.launchPersistentContext("", options);
try {
  context.setDefaultTimeout(30000);
  await context.route(/^https?:/, (route) => route.abort());
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const host = new URL(worker.url()).host;
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const open = (path) => page.goto("chrome-extension://" + host + "/" + path);
  await open("options.html#streaming-video");
  await sites(page);
  await open("options.html#misc-settings");
  await roundTrip(page);
  await open("options.html#savi-settings");
  await translationPreference(page, expect);
  await open("options.html#about");
  const credits = page.locator("#about-panel details");
  await credits.locator("summary").click();
  await expect(credits).toContainText(
    readFileSync("apps/extension/LICENSE.md", "utf8").trim(),
    { useInnerText: true },
  );
  console.log("Verified the complete asbplayer notice in About");
  await open("popup-ui.html");
  await preferences(page);
  await recoveryAlerts(page, expect);
  await open("sidepanel.html");
  await panel(page);
  for (const lang of ["en", "ja", "ko", "fi", "pl"]) {
    if (lang === "fi") await page.setViewportSize({ width: 390, height: 844 });
    await open("ftue-ui.html?lang=" + lang);
    await tutorial(page, lang);
  }
  assert.deepEqual(errors, []);
  for (const theme of ["dark", "light"]) {
    const fixture = await context.newPage();
    fixture.on("pageerror", (error) => errors.push(error.message));
    if (theme === "light") {
      await fixture.setViewportSize({ width: 390, height: 844 });
    }
    await captions(fixture, build, expect, theme);
    await fixture.close();
  }
  await open("popup-ui.html");
  await savedClipProfile(page, expect);
  assert.deepEqual(errors, []);
} finally {
  await context.close();
}

await updateRecovery(chromium, options, expect);

// The fixture supplies its own browser runtime and synthetic audio.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) => route.abort());
  await spotifyReading(page);
  for (const width of [390, 1280]) await clipEditor(browser, expect, width);
  await subtitleReadings(browser, expect);
  await extensionStats(browser, expect);
} finally {
  await browser.close();
}
