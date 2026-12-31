import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { checkSharedNotices } from "../../../scripts/client-notices.mjs";
import test from "node:test";
import { chromium } from "@playwright/test";
import { preview } from "vite";

test("the web build includes the font, icon and kanji licenses", () => {
  const path = new URL("../dist/THIRD_PARTY_NOTICES.txt", import.meta.url);
  checkSharedNotices(readFileSync(path, "utf8"));
});

test("the first online visit saves the shell for offline use", async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(async () => {
    const closed = once(server.httpServer, "close");
    server.httpServer.close();
    await closed;
  });
  const browser = await chromium.launch({ channel: "chromium" });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  const rendered = () => document.querySelector("#root")?.textContent?.trim();
  await page.waitForFunction(rendered);
  const onlineText = await page.locator("#root").innerText();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  // HTTP cache hits would conceal missing service-worker assets.
  const devtools = await context.newCDPSession(page);
  await devtools.send("Network.clearBrowserCache");
  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(rendered);
  assert.equal(await page.locator("#root").innerText(), onlineText);
  assert.ok(
    await page.evaluate(() =>
      [...document.styleSheets].some((sheet) => sheet.cssRules.length > 0),
    ),
    "the shell stylesheet also loads offline",
  );
});
