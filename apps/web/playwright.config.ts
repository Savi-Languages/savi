import { defineConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const guard = fileURLToPath(
  new URL("../../scripts/guard.mjs", import.meta.url),
);
const port = Number(execFileSync(process.execPath, [guard, "qa"]));
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Invalid workspace QA port");
process.env.SAVI_QA_PORT = String(port);
export default defineConfig({
  // Twice Playwright's default. Which tests hit 30s on a loaded Windows VM
  // changed from run to run, Chromium included, and one timed out in
  // page.goto while Vite was still compiling: the machine was slow, not a
  // test. A passing test is no slower for the headroom.
  timeout: 60_000,
  workers: 3,
  testDir: "./qa",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  use: {
    // Bound missing-control waits within a shard. Keep navigation and
    // explicit long-running playback expectations on their own budgets.
    actionTimeout: process.env.CI ? 15_000 : 0,
    baseURL: `http://127.0.0.1:${port}`,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  outputDir: "../../.test-runtime/mobile-review/results",
  reporter: process.env.SAVI_REQUIRED_VISUAL
    ? [["list"], ["./qa/required-visual.ts"]]
    : [["list"]],
  webServer: {
    command: `pnpm dev --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/qa/`,
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "small-phone",
      use: {
        browserName: "chromium",
        viewport: { width: 320, height: 740 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "iphone-webkit",
      use: {
        browserName: "webkit",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "android",
      use: {
        browserName: "chromium",
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "phone-landscape",
      use: {
        browserName: "chromium",
        viewport: { width: 844, height: 390 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "tablet",
      use: {
        browserName: "webkit",
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
      },
    },
    {
      name: "desktop",
      use: { browserName: "chromium", viewport: { width: 1280, height: 900 } },
    },
  ],
});
