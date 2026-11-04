#!/usr/bin/env node
// Actual Android WebView + native engine. Synthetic QA app only; no account
// data.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, writeFileSync } from "node:fs";
const [device, mode = "foreground"] = process.argv.slice(2);
if (!device || !["foreground", "locked", "locked-sleep"].includes(mode))
  throw Error(
    "Usage: check-autonext.mjs DEVICE foreground|locked|locked-sleep",
  );
const adb =
  process.env.ADB ??
  "/Users/khalifaibrahim/Library/Android/sdk/platform-tools/adb";
const run = (...args) =>
  execFileSync(adb, ["-s", device, ...args], { encoding: "utf8" });
// Other Savi variants can have their own paused session. Never let their state
// satisfy a QA assertion merely because they appear later in dumpsys output.
const qaSession = () =>
  run("shell", "dumpsys", "media_session").match(
    /package=com\.savilanguages\.mobile\.qa\n[\s\S]*?(?=\n {4}\S|\n\S|$)/,
  )?.[0] ?? "";
const port = device.startsWith("emulator") ? 9227 : 9237;
let ws,
  sequence = 0;
const pending = new Map();
async function connect() {
  const pid = run("shell", "pidof", "com.savilanguages.mobile.qa").trim();
  run("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  let tabs;
  await until(async () => {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      return tabs.length > 0;
    } catch {
      return false;
    }
  }, 15000);
  ws = new WebSocket(tabs[0].webSocketDebuggerUrl);
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  await until(() =>
    evaluate('Boolean(document.body?.innerText.includes("Savi QA"))'),
  );
}
function call(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
  return r.result.value;
}
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await delay(200);
  }
  throw Error("Timed out waiting for playback assertion");
}
async function click(label) {
  await until(() =>
    evaluate(
      `Boolean(Array.from(document.querySelectorAll('button')).find(` +
        `b=>!b.disabled&&(b.getAttribute('aria-label')||b.textContent)===` +
        `${JSON.stringify(label)}))`,
    ),
  );
  await evaluate(
    `Array.from(document.querySelectorAll('button')).find(` +
      `b=>!b.disabled&&(b.getAttribute('aria-label')||b.textContent)===` +
      `${JSON.stringify(label)}).click()`,
  );
}
const snapshot = () =>
  evaluate(
    `({title:document.querySelector('h1')?.textContent,` +
      `playing:!!document.querySelector('button[aria-label="Pause"]'),` +
      `position:Number(document.querySelector(` +
      `'input[aria-label="Seek"]')?.value),` +
      `error:document.querySelector('[role="alert"]')?.textContent})`,
  );
async function assertTrack(number) {
  await until(async () => {
    const s = await snapshot();
    return (
      s.title === `S01E0${number} Episode ${number}` &&
      s.playing &&
      s.position > 0
    );
  }, 90000);
  console.log(
    JSON.stringify({ ...(await snapshot()), at: new Date().toISOString() }),
  );
}
try {
  run("shell", "input", "keyevent", "224");
  if (device.startsWith("emulator")) run("shell", "wm", "dismiss-keyguard");
  run("shell", "am", "force-stop", "com.savilanguages.mobile.qa");
  run(
    "shell",
    "am",
    "start",
    "-n",
    "com.savilanguages.mobile.qa/com.savilanguages.mobile.MainActivity",
  );
  await delay(1800);
  await connect();
  await click("player");
  await click("Previous episode: S01E01 Episode 1");
  await until(() =>
    evaluate(
      "Number(document.querySelector('input[aria-label=\"Seek\"]')?.max)>0",
    ),
  );
  await click("Play");
  await assertTrack(1);
  if (mode === "locked" || mode === "locked-sleep") {
    if (mode === "locked-sleep") {
      // Real wall-clock native deadline, not a simulated/accelerated clock.
      await evaluate(
        `new Promise(async resolve=>{` +
          `const plugin=window.Capacitor.Plugins.SaviPlayback;let handle;` +
          `handle=await plugin.addListener('state',async s=>{` +
          `if(!s.playing)return;await handle.remove();` +
          `await plugin.sleep({id:s.id,deadline:Date.now()+35000});` +
          `resolve(true);});})`,
      );
    }
    ws.close();
    ws = null;
    run("shell", "input", "keyevent", "3");
    run("shell", "input", "keyevent", "223");
    const started = Date.now();
    // Do not wake the WebView or inject playback events while locked.
    for (const episode of mode === "locked" ? [2, 3] : [2]) {
      await until(() => {
        const section = qaSession();
        return (
          section.includes(`description=S01E0${episode} Episode ${episode}`) &&
          section.includes("state=PLAYING(3)")
        );
      }, 45000);
      console.log(
        `LOCKED: native episode ${episode} playing after ` +
          `${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    }
    if (mode === "locked-sleep") {
      await until(() => {
        const section = qaSession();
        return (
          section.includes("description=S01E02 Episode 2") &&
          section.includes("state=PAUSED(2)")
        );
      }, 15000);
      console.log(
        `LOCKED: native sleep paused episode 2 after ` +
          `${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
      if (Date.now() - started < 33000)
        throw Error("Sleep paused before its real deadline");
      const stoppedPosition = Number(
        qaSession().match(/\bposition=(\d+)/)?.[1],
      );
      await delay(1200);
      if (!qaSession().includes("state=PAUSED(2)"))
        throw Error("Sleep restarted unexpectedly");
      // Dispatch through MediaSession: raw InputManager key injection can be
      // discarded while the headless emulator display is asleep.
      run("shell", "cmd", "media_session", "dispatch", "play");
      await until(() => qaSession().includes("state=PLAYING(3)"));
      const resumedPosition = Number(
        qaSession().match(/\bposition=(\d+)/)?.[1],
      );
      if (
        !Number.isFinite(stoppedPosition) ||
        !Number.isFinite(resumedPosition) ||
        resumedPosition < stoppedPosition
      )
        throw Error("Sleep resume lost its checkpoint");
      console.log(
        `LOCKED: deliberate media-button resume passed ` +
          `(${stoppedPosition}ms → ${resumedPosition}ms)`,
      );
    }
    // Leave no unexpected audio.
    run("shell", "cmd", "media_session", "dispatch", "pause");
  } else {
    await click("Sleep timer");
    await click("5 min");
    await assertTrack(2);
    await assertTrack(3);
    const timer = await evaluate(
      'document.querySelector(".sleep-timer-trigger")' +
        '?.getAttribute("aria-label")',
    );
    if (!timer?.includes("remaining"))
      throw Error("Sleep deadline lost across React handoff");
    console.log(`Retained timer: ${timer}`);
    await click(timer);
    await click("Cancel timer");
    await click("Pause");
    const folder = `/tmp/savi-autonext-${device}`;
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      `${folder}/foreground.png`,
      execFileSync(adb, ["-s", device, "exec-out", "screencap", "-p"]),
    );
  }
  console.log(`PASS: ${device} ${mode}`);
} finally {
  ws?.close();
  run("forward", "--remove", `tcp:${port}`);
}
