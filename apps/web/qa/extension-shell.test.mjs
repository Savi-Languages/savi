import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "@playwright/test";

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
