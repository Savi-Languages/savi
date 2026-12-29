import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "@playwright/test";

test("extension stats end at midnight after a skipped hour", async (t) => {
  const extension = new URL("../../extension/", import.meta.url);
  const require = createRequire(new URL("package.json", extension));
  const file = new URL("src/savi/watch-review/personal-stats.ts", extension);
  const code = await require("esbuild").build({
    entryPoints: [fileURLToPath(file)],
    bundle: true,
    globalName: "stats",
    write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    timezoneId: "America/Santiago",
    offline: true,
  });
  await page.addScriptTag({ content: code.outputFiles[0].text });
  const bounds = await page.evaluate(() =>
    window.stats.localStatsDay(new Date("2026-09-06T16:00Z")),
  );
  assert.deepEqual(bounds, {
    fromMs: Date.parse("2026-09-06T04:00Z"),
    toMs: Date.parse("2026-09-07T03:00Z"),
  });
});

test("unpacked extension shows settings offline", async (t) => {
  const folder = new URL(
    "../../extension/.output/chrome-mv3/",
    import.meta.url,
  );
  const path = fileURLToPath(folder).replace(/[\\/]$/, "");
  const manifest = JSON.parse(
    await readFile(new URL("manifest.json", folder), "utf8"),
  );
  assert.equal(manifest.manifest_version, 3);
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [
      "--disable-extensions-except=" + path,
      "--load-extension=" + path,
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  t.after(() => context.close());
  await context.setOffline(true);
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 45_000 }));
  const url = new URL(worker.url());
  assert.equal(url.protocol, "chrome-extension:");
  assert.equal(
    await worker.evaluate(() => chrome.runtime.getManifest().version),
    manifest.version,
  );
  const page = await context.newPage();
  await page.goto(new URL("options.html", url).href);
  await page.waitForFunction(
    () => (document.querySelector("#root")?.innerText.trim().length ?? 0) > 60,
    undefined,
    { timeout: 45_000 },
  );
  assert.ok(await page.locator("button, input, select").count());
});
