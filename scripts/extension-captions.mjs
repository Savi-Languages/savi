import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Use the built page adapter and the same frame protocol as the player.
// Serve only fixture data, with no connection to a streaming service.
export async function captions(page, build, expect, themeType) {
  const strings = JSON.parse(
    readFileSync(join(build, "asbplayer-locales/en.json"), "utf8"),
  );
  const origin = "https://player.test";
  await page.route(origin + "/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/youtube-page.js" || path === "/video-data-sync-ui.js") {
      return route.fulfill({
        contentType: "application/javascript; charset=utf-8",
        path: join(build, path),
      });
    }
    const loc = JSON.stringify({ lang: "en", strings }).replaceAll(
      "<",
      "\\u003c",
    );
    const frame = `<div id="root"></div>
      <script id="loc" type="application/json">${loc}</script>
      <script src="/video-data-sync-ui.js"></script>`;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        path === "/frame"
          ? frame
          : `<div id="movie_player"></div>
        <script src="/youtube-page.js"></script>`,
    });
  });
  await page.goto(origin + "/watch?v=fixture");
  await page.evaluate(async (themeType) => {
    const player = document.querySelector("#movie_player");
    const ja = { displayName: "Japanese", languageCode: "ja" };
    player.getVideoData = () => ({ video_id: "fixture", title: "Practice" });
    player.getAudioTrack = () => ({
      captionTracks: [
        { ...ja, kind: "asr", url: "/old?v=previous&pot=fixture" },
        { ...ja, kind: "asr", url: "/a?v=fixture&pot=fixture" },
        { ...ja, vssId: ".ja", url: "/c?v=fixture&pot=fixture" },
        { ...ja, url: "/u?pot=fixture", isTranslatable: false },
      ],
    });
    const response = new Promise((resolve) => {
      document.addEventListener(
        "asbplayer-synced-data",
        (event) => {
          resolve(event.detail);
        },
        { once: true },
      );
    });
    document.dispatchEvent(
      new CustomEvent("asbplayer-get-synced-data", {
        detail: { targetTranslationLanguageCodes: ["en"] },
      }),
    );
    const { subtitles } = await response;
    const frame = document.createElement("iframe");
    frame.src = "/frame";
    frame.style = "position:fixed;inset:0;width:100%;height:100%;border:0";
    window.confirmations = [];
    window.addEventListener("message", ({ source, data }) => {
      if (source !== frame.contentWindow) return;
      const { command, frameId, message } = data.message;
      if (command === "ready") {
        const send = (message) =>
          source.postMessage(
            {
              sender: "asbplayer-video",
              message: { frameId, command: "sendClientMessage", message },
            },
            location.origin,
          );
        window.updatePicker = (state) =>
          send({ command: "updateState", state });
        window.reply = send;
        window.updatePicker({
          open: true,
          isLoading: false,
          hasSeenFtue: true,
          settings: { profiles: [], themeType },
          suggestedName: "Practice",
          subtitles,
          selectedSubtitle: [subtitles[0].id, subtitles[1].id, "-"],
        });
      } else if (message?.command === "searchOnlineSubtitles") {
        window.reply({
          messageId: message.messageId,
          ok: true,
          results: [{ fileId: 1, fileName: "fixture.srt", language: "fr" }],
        });
      } else if (message?.command === "downloadOnlineSubtitle") {
        window.reply({
          messageId: message.messageId,
          ok: true,
          name: "fixture.srt",
          content: "1\n00:00:01,000 --> 00:00:02,000\nPractice\n",
        });
      } else if (message?.command === "confirm") {
        window.confirmations.push(message.data);
      }
    });
    document.body.appendChild(frame);
  }, themeType);

  const picker = page.frameLocator('iframe[src="/frame"]');
  const slots = picker.getByRole("combobox");
  const primary = slots.nth(0);
  const secondary = slots.nth(1);
  const third = slots.nth(2);
  const option = (name) => picker.getByRole("option", { name, exact: true });
  const expectFullLabel = async (item) => {
    await expect(item).toBeVisible();
    const fits = await item.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth + 1 &&
        node.scrollHeight <= node.clientHeight + 1 &&
        node.getBoundingClientRect().right <= window.innerWidth,
    );
    assert.ok(fits, "The complete caption source should fit the control");
  };
  const creator = "Japanese · Creator-provided";
  const automatic = "Japanese · Auto-generated";
  const unknown = "Japanese · Source unknown";
  const translated = "en · YouTube auto-translation of Japanese [ja]";
  const translation = translated + " (Creator-provided)";
  await expect(primary).toHaveText(automatic);
  await expect(secondary).toHaveText(translated + " (Auto-generated)");
  await expectFullLabel(secondary);
  await primary.click();
  await option(creator).click();
  await expect(secondary).toHaveText(translation);
  await primary.click();
  await option(automatic).click();
  await expect(secondary).toHaveText(translated + " (Auto-generated)");
  await primary.focus();
  await page.keyboard.press("Enter");
  for (const name of [creator, automatic, unknown]) {
    await expect(option(name)).toBeVisible();
  }
  await option(unknown).click();
  await expect(secondary).toHaveText("Empty");
  await primary.click();
  await option(creator).click();
  await secondary.click();
  await expect(option(translated + " (Auto-generated)")).toHaveCount(0);
  await expectFullLabel(option(translation));
  await option(translation).click();
  await expect(secondary).toHaveText(translation);
  await third.click();
  await option("Search online subtitles").click();
  const search = picker.getByRole("textbox", { name: "Search term" });
  await search.fill("Practice");
  await search.press("Enter");
  await picker.getByText("fixture.srt", { exact: true }).click();
  await expect(third).toHaveText("fixture.srt");
  await expect(primary).toHaveText(creator);
  await expect(secondary).toHaveText(translation);
  const addLocal = async () => {
    await third.click();
    const chooser = page.waitForEvent("filechooser");
    await option("Open Files").click();
    await (
      await chooser
    ).setFiles({
      name: "practice.srt",
      mimeType: "text/plain",
      buffer: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\nPractice\n"),
    });
    await expect(third).toHaveText("practice.srt");
  };
  await addLocal();
  await expect(primary).toHaveText(creator);
  await expect(secondary).toHaveText(translation);
  await expect(primary).toHaveAccessibleName(
    /Subtitle Track 1.*Creator-provided/,
  );
  await expect(secondary).toHaveAccessibleName(
    /Subtitle Track 2.*Japanese .*Creator-provided/,
  );
  const load = picker.getByRole("button", { name: "Load Subtitles" });
  await load.click();
  await page.waitForFunction(() => window.confirmations.length === 1);
  const [first, second, file] = await page.evaluate(
    () => window.confirmations[0],
  );
  assert.equal(first.captionSource, "creator");
  assert.equal(second.translationOf, first.id);
  assert.equal(file.label, "practice.srt");
  assert.equal(file.localFile, true);

  const longLabel = "Japanese · " + "Practice ".repeat(8).trim();
  await page.evaluate(
    (label) =>
      window.updatePicker({
        open: true,
        suggestedName: "One track",
        subtitles: [
          {
            id: "single",
            language: "ja",
            captionSource: "unknown",
            label,
            url: "/only",
          },
        ],
        selectedSubtitle: ["single", window.confirmations[0][1].id, "-"],
      }),
    longLabel,
  );
  await expect(primary).toHaveAccessibleName(/Practice · Source unknown$/);
  await expectFullLabel(primary);
  await expect(secondary).toHaveText("Empty");
  await primary.click();
  await expect(
    picker.getByRole("option", { name: /auto-translation/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.evaluate(() =>
    window.updatePicker({
      open: true,
      suggestedName: "No tracks",
      subtitles: [],
      selectedSubtitle: ["-", "-", "-"],
    }),
  );
  for (const slot of [primary, secondary, third]) {
    await expect(slot).toHaveText("Empty");
  }
  await addLocal();
  await load.click();
  await page.waitForFunction(() => window.confirmations.length === 2);
  const last = await page.evaluate(() => window.confirmations[1]);
  assert.deepEqual(
    last.map((row) => row.label),
    ["Empty", "Empty", "practice.srt"],
  );
  console.log(
    "Verified caption sources, translations and file selection",
    themeType,
  );
}

export async function translationPreference(page, expect) {
  const menu = page.getByRole("combobox", {
    name: "Show translations",
    exact: true,
  });
  await expect(menu).toHaveValue("paused");
  await menu.focus();
  await page.keyboard.press("End");
  await expect(menu).toHaveValue("off");
  await page.waitForFunction(
    async () =>
      (await chrome.storage.local.get("saviTranslationDisplay"))
        .saviTranslationDisplay === "off",
  );
  await page.reload();
  await expect(menu).toHaveValue("off");
  await menu.selectOption({ label: "Always" });
  await expect(menu).toHaveValue("always");
  await menu.selectOption({ label: "On pause" });
  await expect(menu).toHaveValue("paused");
  console.log("Verified translation display choices and keyboard persistence");
}
