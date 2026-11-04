// Cold-process durability on a real native engine. Synthetic QA app only.
// Usage: node apps/web/e2e/native-listening-journal.mjs emulator-5556
import { chromium, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { startNativePlayback } from "./native-playback-wait.mjs";
const device = process.argv[2];
if (!device) throw Error("Specify a QA device");
const adb =
  process.env.ADB ??
  "/Users/khalifaibrahim/Library/Android/sdk/platform-tools/adb";
const port = device.startsWith("emulator") ? 9227 : 9237;
const run = (...args) =>
  execFileSync(adb, ["-s", device, ...args], {
    encoding: "utf8",
    timeout: 30000,
  });
let browser;
async function open() {
  run("shell", "input", "keyevent", "224");
  if (device.startsWith("emulator")) run("shell", "wm", "dismiss-keyguard");
  run(
    "shell",
    "am",
    "start",
    "-n",
    "com.savilanguages.mobile.qa/com.savilanguages.mobile.MainActivity",
  );
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const pid = run("shell", "pidof", "com.savilanguages.mobile.qa").trim();
      run(
        "forward",
        `tcp:${port}`,
        `localabstract:webview_devtools_remote_${pid}`,
      );
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 5000,
      });
      const page = browser.contexts()[0].pages()[0];
      const info = await page.evaluate(() =>
        window.Capacitor.Plugins.App.getInfo(),
      );
      if (info.id !== "com.savilanguages.mobile.qa")
        throw Error("Refusing personal app");
      await page.goto("https://localhost/", {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      await expect(page.getByText("Savi QA", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      return page;
    } catch (error) {
      if (browser) await browser.close();
      browser = undefined;
      await delay(1000);
    }
  }
  throw Error("QA WebView unavailable");
}
try {
  run("shell", "am", "force-stop", "com.savilanguages.mobile.qa");
  let page = await open();
  await page.evaluate(async () => {
    const p = window.Capacitor.Plugins.SaviPlayback;
    await p.selectOwner({ owner: "mobile-qa" });
    // A failed previous QA run may have left this fixture's checkpoint. Never
    // remove another episode/account's records to make the assertion pass.
    const prior = await p.listeningEvents({ owner: "mobile-qa" });
    await p.acknowledgeListening({
      owner: "mobile-qa",
      ids: prior.sessions
        .filter((s) => s.source === "relisten:qa-journal-cold")
        .map((s) => s.id),
    });
    await p.load({
      id: "qa-journal",
      owner: "mobile-qa",
      episodeId: "qa-journal-cold",
      url: "asset:///public/qa-audio.m4a",
      startMs: 0,
    });
    await p.info({
      id: "qa-journal",
      title: "QA listening journal",
      episodeId: "qa-journal-cold",
      lang: "ja",
      lineStartsMs: [],
    });
  });
  await startNativePlayback(
    () =>
      page.evaluate(() =>
        window.Capacitor.Plugins.SaviPlayback.status({ id: "qa-journal" }),
      ),
    () =>
      page.evaluate(() =>
        window.Capacitor.Plugins.SaviPlayback.play({ id: "qa-journal" }),
      ),
  );
  await browser.close();
  browser = undefined;
  run("shell", "input", "keyevent", "3");
  run("shell", "input", "keyevent", "223");
  // Real elapsed time with no live WebView debugger and no accelerated clock.
  await delay(12000);
  run("shell", "am", "force-stop", "com.savilanguages.mobile.qa");
  // Inspect only after termination: diagnostics must not buy another save tick
  // and hide the race this test is intended to catch.
  console.log(
    "QA journal after process termination:",
    run(
      "shell",
      "run-as",
      "com.savilanguages.mobile.qa",
      "cat",
      "shared_prefs/savi-listening-journal.xml",
    ),
  );
  page = await open();
  const result = await page.evaluate(async () => {
    const p = window.Capacitor.Plugins.SaviPlayback;
    const first = await p.listeningEvents({ owner: "mobile-qa" });
    const second = await p.listeningEvents({ owner: "mobile-qa" });
    let denied = false;
    try {
      await p.listeningEvents({ owner: "another-account" });
    } catch {
      denied = true;
    }
    const rows = first.sessions.filter(
      (s) => s.source === "relisten:qa-journal-cold",
    );
    await p.acknowledgeListening({
      owner: "mobile-qa",
      ids: rows.map((s) => s.id),
    });
    const after = await p.listeningEvents({ owner: "mobile-qa" });
    return {
      rows,
      stable: JSON.stringify(first) === JSON.stringify(second),
      denied,
      removed: after.sessions.every(
        (s) => s.source !== "relisten:qa-journal-cold",
      ),
    };
  });
  if (
    result.rows.length !== 1 ||
    result.rows[0].engagedMs < 7000 ||
    result.rows[0].engagedMs > 14000 ||
    !result.stable ||
    !result.denied ||
    !result.removed
  )
    throw Error(JSON.stringify(result));
  console.log(
    "PASS: locked native playback, force-stop checkpoint recovery, " +
      "immutable replay, account denial, and acknowledgment",
    JSON.stringify(result),
  );
} finally {
  if (browser) await browser.close();
  run("forward", "--remove", `tcp:${port}`);
}
