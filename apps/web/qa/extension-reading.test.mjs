import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium, expect } from "@playwright/test";

// Isolated native transcript fixture. No sign-in or access to a live site.
test("keeps one source across transcript changes", async (t) => {
  const extension = new URL("../../extension/", import.meta.url);
  const root = new URL("qa/spotify/", extension);
  const require = createRequire(new URL("package.json", extension));
  const { build } = require("esbuild");
  const result = await build({
    entryPoints: [fileURLToPath(new URL("fixture.ts", root))],
    alias: { "@": fileURLToPath(new URL("src/", extension)) },
    write: false,
    bundle: true,
    platform: "browser",
  });
  const browser = await chromium.launch({
    args: ["--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const html = await readFile(new URL("index.html", root), "utf8");
  const origin = "http://localhost:4178/";
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === origin)
      return route.fulfill({ body: html, contentType: "text/html" });
    if (url === origin + "fixture.js")
      return route.fulfill({
        body: result.outputFiles[0].text,
        contentType: "text/javascript",
      });
    return route.abort();
  });
  await page.goto(origin);
  const line = page.locator("#native-lyrics [data-savi-spotify-line]").first();
  const caption = page.locator("[data-savi-spotify-caption]");
  await expect(line).toHaveAttribute("data-savi-current", "true", {
    timeout: 12000,
  });
  await expect(caption).toBeHidden();
  const toggle = page.getByRole("button", { name: "Toggle native transcript" });
  await toggle.click();
  await expect(caption).toBeVisible();
  await expect(caption).toContainText("旅行");
  await toggle.click();
  await expect(caption).toBeHidden();
  await expect(line).toBeVisible();
  await page.getByRole("button", { name: "Preview word hover" }).click();
  await expect(page.locator("#events")).toContainText("旅行");

  // Now Playing can switch before the existing lyrics panel is repainted.
  await page.locator('[data-testid="context-item-link"]').evaluate((link) => {
    link.href = "https://open.spotify.com/track/abcdefghijklmnopqrstuv";
    link.textContent = "Another synthetic track";
  });
  await expect(line).toHaveCount(0);
  await expect(caption).toBeHidden();
  const row = page.locator("#native-lyrics p").first();
  await row.evaluate((el) => {
    el.textContent = "次の曲です。";
  });
  await expect(line).toHaveText("次の曲です。");
  await expect(
    page.locator("#native-lyrics [data-savi-spotify-line]"),
  ).toHaveCount(1);
  await expect(
    page.locator("#native-lyrics [data-savi-spotify-translation]"),
  ).toHaveCount(0);
});
