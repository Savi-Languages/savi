import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { silence } from "./extension-recovery.mjs";

// The production statistics drawer receives synthetic dictionary snapshots.
// Account storage and every HTTP response exist only in this test page.
export async function extensionStats(browser, expect, capture) {
  const dir = resolve("apps/extension");
  const { build } = createRequire(resolve(dir, "package.json"))("esbuild");
  const bundle = await build({
    absWorkingDir: dir,
    entryPoints: ["qa/stats/fixture.jsx"],
    alias: { "@": resolve(dir, "src") },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.WXT_SAVI_CLOUD_URL": "undefined",
    },
    platform: "browser",
    bundle: true,
    write: false,
    jsx: "automatic",
    minify: true,
    loader: {
      ".svg": "dataurl",
      ".png": "dataurl",
      ".woff2": "dataurl",
      ".css": "empty",
    },
  });
  for (const width of [390, 1160]) {
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport: { width, height: 840 },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(10000);
      const issues = [];
      page.on("pageerror", (err) => issues.push(err.message));
      await page.addInitScript(() => {
        const listeners = new Set();
        let saviAccount = {
          userId: "qa",
          accessToken: "synthetic",
          expiresAt: Date.now() / 1000 + 3600,
        };
        const set = async (change) => {
          for (const fn of listeners) fn(change);
        };
        window.signOut = async () => {
          saviAccount = undefined;
          await set({ saviAccount: {} });
        };
        window.browser = {
          storage: {
            local: { get: async () => ({ saviAccount }), set },
            onChanged: {
              addListener: (fn) => listeners.add(fn),
              removeListener: (fn) => listeners.delete(fn),
            },
          },
        };
      });
      let learned = false;
      let permission = false;
      const saved = Array.from({ length: 7 }, (_, i) => ({
        id: "line-" + i,
        lang: "ja-JP",
        episodeId: i ? "qa:other" : "qa:river",
        episodeTitle: i ? "Another story" : "At the river",
        lineStartMs: 2412,
        lineEndMs: 3400,
        lineText: i ? "Saved example " + i : "川のそば",
        createdAtMs: 100 - i,
        bookmarked: true,
        dismissed: i === 0,
        textTiming: i > 1 ? "untimed" : "timed",
      }));
      const base = "https://stats.test";
      await page.route("**/*", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;
        if (url.origin === base && request.method() === "GET") {
          if (path === "/")
            return route.fulfill({
              contentType: "text/html",
              body:
                '<!doctype html><meta charset="utf-8"><div id="root"></div>' +
                '<video muted preload="auto" hidden ' +
                'src="data:audio/wav;base64,' +
                silence().toString("base64") +
                '"></video><script src="/stats.js"></script>',
            });
          if (path === "/stats.js")
            return route.fulfill({
              contentType: "application/javascript",
              body: bundle.outputFiles[0].text,
            });
          if (request.headers().authorization === "Bearer synthetic") {
            if (path === "/v2/settings")
              return route.fulfill({
                json: { settings: { targetLanguage: { value: "ja-JP" } } },
              });
            if (path === "/v2/watch-review" && url.search === "?saved=true")
              return permission
                ? route.fulfill({ json: { items: saved } })
                : route.fulfill({ status: 403, json: {} });
            if (path === "/v2/stats/personal")
              return route.fulfill({
                json: {
                  lang: "ja",
                  fromMs: Number(url.searchParams.get("fromMs")),
                  toMs: Number(url.searchParams.get("toMs")),
                  // Match the app's library fixture in serveReadingCoast.ts.
                  known: 38,
                  saved: 7,
                  due: 3,
                  measuredMs: 840000,
                },
              });
            if (
              path === "/v2/words/ja/buckets" &&
              url.search === "?review=true"
            )
              return route.fulfill({
                json: {
                  buckets: {
                    川: "known",
                    山: learned ? "known" : "word_box",
                    空: "new",
                    ["例".repeat(44)]: "new",
                  },
                  review: {
                    lang: "ja",
                    dueAtMs: { 山: Date.UTC(2026, 11, 22) },
                  },
                },
              });
          }
        }
        issues.push("Unexpected request " + path);
        return route.abort();
      });
      try {
        await page.goto(base + "/?" + theme);
        const button = (name) =>
          page.getByRole("button", { name, exact: true });
        const press = async (name) => button(name).press("Enter");
        await press("Personal stats");
        await expect(page.getByText("Known words · 38")).toBeVisible();
        await expect(page.getByText("Episode cards due · 3")).toBeVisible();
        await expect(
          page.getByText("Saved · 7", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("JA · Measured today · 14 min"),
        ).toBeVisible();
        await expect(button("Track 2")).toHaveAttribute("aria-pressed", "true");
        await expect(button("WaniKani statistics")).toBeVisible();
        await press("Savi");
        const title = page.getByText("Track 2 · JA study words");
        await expect(title).toBeVisible();
        await expect(page.getByText(/Known · 1\s+Learning · 1/)).toBeVisible();
        const today = page.getByText("Due by today", { exact: true });
        await expect(today.locator("..")).toHaveText(/Due by today\s*1/);
        const panel = title.locator("..");
        await expect(panel.getByText("空", { exact: true })).toHaveCount(0);
        assert.ok(
          await panel.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.getBoundingClientRect().right <= innerWidth + 1,
          ),
        );
        if (capture) await capture(panel, theme, width);
        learned = true;
        await page.evaluate(() => window.refreshKnowledge());
        await expect(page.getByText(/Known · 2\s+Learning · 0/)).toBeVisible();
        await press("Track 3");
        await expect(page.getByText("Track 3 · JA study words")).toBeVisible();
        await expect(page.getByText("空", { exact: true })).toBeVisible();
        await press("WaniKani statistics");
        await expect(
          page.getByRole("button", {
            name: "WaniKani statistics",
            exact: true,
            pressed: true,
          }),
        ).toBeVisible();
        await press("Savi");
        await expect(page.getByText("Track 3 · JA study words")).toBeVisible();
        const line = page.getByText("川のそば", { exact: true });
        const openSaved = () => press("Saved · 7");
        await openSaved();
        await expect(
          page.getByText("Permission required to read stats."),
        ).toBeVisible();
        await expect(line).toHaveCount(0);
        permission = true;
        await openSaved();
        await openSaved();
        await expect(line).toBeVisible();
        await expect(page.getByText("Saved example 6")).toHaveCount(0);
        if (capture)
          await capture(line.locator("../.."), "saved-" + theme, width);
        await press("Show more saved items");
        await expect(page.getByText("Saved example 6")).toBeVisible();
        const playback = () =>
          page.evaluate(() => {
            const v = document.querySelector("video");
            return {
              paused: v.paused,
              seconds: v.currentTime,
              requests: window.playbackRequests,
            };
          });
        const untouched = { paused: true, seconds: 0, requests: [] };
        assert.deepEqual(await playback(), untouched);
        await press("Go to 00:02 in Another story");
        await expect(page.getByText(/Open the matching video/)).toBeVisible();
        assert.deepEqual(await playback(), untouched);
        await press("Go to 00:02 in At the river");
        await expect(page.getByText("At the saved line.")).toBeVisible();
        const restored = await playback();
        assert.ok(Math.abs(restored.seconds - 2.412) < 0.05);
        assert.equal(restored.paused, true);
        assert.deepEqual(restored.requests, [2.412]);
        await press("Refresh stats");
        await expect(line).toHaveCount(0);
        assert.deepEqual(await playback(), restored);
        if (theme === "light" && width === 390) {
          await page.evaluate(() => window.startMeasuredPlayback());
          await openSaved();
          await expect(line).toBeVisible();
          await press("Refresh stats");
          await expect(line).toHaveCount(0);
          await page.waitForFunction(
            () => document.querySelector("video").currentTime >= 5.55,
          );
          assert.equal((await playback()).paused, false);
          const { sessions, elapsed } = await page.evaluate(() =>
            window.stopMeasuredPlayback(),
          );
          assert.equal(sessions.length, 1);
          assert.ok(elapsed > 5000 && Math.abs(sessions[0] - elapsed) < 200);
          console.log(
            "Verified single engagement session during stats refresh",
            sessions[0],
            elapsed,
          );
        }
        await openSaved();
        await expect(line).toBeVisible();
        await page.context().setOffline(true);
        await expect(line).toHaveCount(0);
        await expect(
          page.getByText("Offline. Reconnect to refresh stats."),
        ).toHaveCount(2);
        await page.context().setOffline(false);
        await openSaved();
        await expect(line).toBeVisible();
        await page.evaluate(() => window.signOut());
        await expect(line).toHaveCount(0);
        await expect(
          page.getByText("Sign in to see personal stats."),
        ).toHaveCount(2);
        await expect(page.getByText("Known words · 38")).toHaveCount(0);
        await expect(page.getByText("空", { exact: true })).toHaveCount(0);
        assert.deepEqual(
          await page.evaluate(() => window.playbackRequests),
          [2.412],
        );
        assert.deepEqual(issues, []);
        console.log(
          "Verified Savi track words, Saved seek, pause and sign-out",
          theme,
          width,
        );
      } catch (err) {
        if (issues.length) console.error(issues);
        throw err;
      } finally {
        await page.close();
      }
    }
  }
}
