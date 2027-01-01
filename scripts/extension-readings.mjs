import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const tokens = [
  ["🌅"],
  ["夕暮れ", "ユウグレ"],
  ["に"],
  ["切符"],
  ["を買う。"],
  ["明日", "アシタ"],
  ["も"],
  ["明日", "アス"],
  ["も。"],
].map(([text, reading]) => ({ text, reading, lemma: text }));
const sentence = tokens.map(({ text }) => text).join("");

// Drive the real subtitle hit testing and word panel. Only the local
// dictionary and the disabled explanation provider are simulated.
function setup({ tokens, sentence }) {
  const line = document.createElement("span");
  line.className = "asbplayer-subtitle-text";
  line.dataset.track = "0";
  line.style.cssText =
    "position:fixed;bottom:36px;left:12px;right:12px;font:22px/1.7 sans-serif";
  tokens.forEach((token, index) => {
    const span = document.createElement("span");
    span.id = "word-" + index;
    span.style.display = "inline-block";
    span.textContent = token.text;
    line.append(span);
  });
  document.body.append(line);
  const video = document.querySelector("video");
  video.currentTime = 4.5;
  const rows = [{ text: sentence, track: 0, start: 4000, end: 6000 }];
  window.queries = [];
  async function sendMessage({ message }) {
    window.queries.push(message);
    const { command, term } = message;
    if (command === "savi-tokenize") return { tokens };
    if (command === "savi-dict") {
      const readings =
        term === "切符"
          ? ["キップ", "きっぷ"]
          : term === "明日"
            ? ["あす", "あした"]
            : ["ゆうぐれ"];
      return { kanji: [], entries: [{ kanji: [term], readings, senses: [] }] };
    }
    if (command === "savi-kanji") return { kanji: [] };
    if (command === "savi-segment-line")
      return { ai: false, tokens: [], unavailable: "disabled" };
    return { explanation: null, unavailable: "disabled" };
  }
  window.browser = { runtime: { sendMessage } };
  const dictionary = new window.saviQA.SaviHoverDictionary(
    () => video,
    () => rows,
  );
  dictionary.start();
}

export async function subtitleReadings(browser, expect, screenshot) {
  const src = resolve("apps/extension/src");
  const { build } = createRequire(resolve("apps/extension/package.json"))(
    "esbuild",
  );
  const bundle = await build({
    stdin: {
      contents: "export {SaviHoverDictionary} from './savi/lookup/hover-dict';",
      resolveDir: src,
    },
    alias: { "@": src },
    format: "iife",
    globalName: "saviQA",
    bundle: true,
    write: false,
  });
  for (const width of [390, 1280]) {
    const touch = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch: touch,
      reducedMotion: "reduce",
    });
    try {
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      await page.route("**/*", (route) =>
        route.request().url() === "http://127.0.0.1/"
          ? route.fulfill({
              contentType: "text/html",
              body:
                '<!doctype html><html lang="ja"><body ' +
                'style="color-scheme:light dark"><video></video></body></html>',
            })
          : route.abort(),
      );
      for (const theme of ["light", "dark"]) {
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        await page.goto("http://127.0.0.1/");
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.evaluate(setup, { tokens, sentence });
        const panel = page.locator(".savi-word-panel");
        for (const [index, expected] of [
          [1, /ゆうぐれ.*ぐれ.*くれ/s],
          [3, /きっぷ.*silent beat/s],
          [5, /あした.*whole word.*bright.*day/s],
          [7, /あす/],
        ]) {
          const word = page.locator("#word-" + index);
          if (touch) await word.tap();
          else await word.click();
          await expect(panel).toBeVisible();
          await expect(panel).toContainText(expected);
          if (index === 7)
            await expect(panel).not.toContainText(/whole word|あした/);
          const bounds = await panel.boundingBox();
          assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
          assert(
            await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          );
          if (index === 5 && screenshot)
            await page.screenshot({
              path: resolve(
                screenshot,
                "sv94-live-overlay-" + width + "-" + theme + ".png",
              ),
            });
          await panel.locator("button[title=Close]").press("Enter");
          await expect(panel).toBeHidden();
        }
        const calls = await page.evaluate(() => window.queries);
        const requests = calls.filter((m) => m.command === "savi-explain-word");
        assert.deepEqual(
          requests.map((m) => [m.term, m.text, m.offsetUtf16, m.reading]),
          [1, 3, 5, 7].map((i) => [
            tokens[i].text,
            sentence,
            tokens
              .slice(0, i)
              .map((t) => t.text)
              .join("").length,
            tokens[i].reading,
          ]),
        );
        assert(
          !calls.some((m) => /grade|watch-interest|mine-line/.test(m.command)),
        );
        assert.deepEqual(errors, []);
        console.log("Checked subtitle readings and offsets", width, theme);
      }
    } finally {
      await page.close();
    }
  }
}
