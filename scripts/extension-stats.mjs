import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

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
                '<script src="/stats.js"></script>',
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
            if (path === "/v2/stats/personal")
              return route.fulfill({
                json: {
                  lang: "ja",
                  fromMs: Number(url.searchParams.get("fromMs")),
                  toMs: Number(url.searchParams.get("toMs")),
                  known: 112,
                  saved: 4,
                  due: 2,
                  measuredMs: 90000,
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
        await expect(page.getByText("Known words · 112")).toBeVisible();
        await expect(
          page.getByText("Saved · 4", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("JA · Measured today · 2 min"),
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
        await page.evaluate(() => window.signOut());
        await expect(
          page.getByText("Sign in to see personal stats."),
        ).toHaveCount(2);
        await expect(page.getByText("Known words · 112")).toHaveCount(0);
        await expect(page.getByText("空", { exact: true })).toHaveCount(0);
        assert.deepEqual(
          await page.evaluate(() => window.playbackRequests),
          [],
        );
        assert.deepEqual(issues, []);
        console.log(
          "Verified Savi track words, refresh and sign-out",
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
