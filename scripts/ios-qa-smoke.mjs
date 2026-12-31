import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMain } from "./is-main.mjs";

const app =
  ".test-runtime/native-qa/Build/Products/Debug-iphonesimulator/App.app";
const bundle = "com.savilanguages.mobile.qa";

// The first boot on a hosted Mac migrates the simulator's system databases.
// The first install on the Intel runner also hit the three-minute cutoff.
// Leave time for launch, screen checks and cleanup within the 20-minute job.
export function commandTimeout(tool, args) {
  if (tool === "xcrun" && args[0] === "simctl") {
    if (args[1] === "bootstatus") return 8 * 60_000;
    if (args[1] === "install") return 210_000;
  }
  return 3 * 60_000;
}

export async function runSmoke(run, dir, wait = delay) {
  const actual = run(
    "plutil",
    "-extract",
    "CFBundleIdentifier",
    "raw",
    "-o",
    "-",
    app + "/Info.plist",
  );
  if (actual.trim() !== bundle) throw Error("Expected the isolated QA bundle");
  const extension = app + "/PlugIns/SaviShare.appex/Info.plist";
  function value(path, key) {
    return run("plutil", "-extract", key, "raw", "-o", "-", path).trim();
  }
  const group = "group." + bundle + ".inbox";
  if (
    value(extension, "CFBundleIdentifier") !== bundle + ".share" ||
    value(extension, "NSExtension.NSExtensionPointIdentifier") !==
      "com.apple.share-services" ||
    value(extension, "SaviInboxGroup") !== group ||
    value(app + "/Info.plist", "SaviInboxGroup") !== group
  )
    throw Error("Expected an isolated QA inbox and Share extension");
  const sim = (...args) => run("xcrun", "simctl", ...args).trim();
  const { devices } = JSON.parse(sim("list", "devices", "--json"));
  const prior = new Set();
  const versions = new Intl.Collator("en", { numeric: true });
  let model;
  for (const [runtime, rows] of Object.entries(devices)) {
    const version = /\.SimRuntime\.iOS-(\d+(?:-\d+)*)$/.exec(runtime)?.[1];
    for (const device of rows) {
      if (device.udid) prior.add(device.udid.toLowerCase());
      const type = device.deviceTypeIdentifier;
      if (
        version &&
        versions.compare(version, "16-4") >= 0 &&
        (!model || versions.compare(version, model.version) > 0) &&
        type?.includes(".SimDeviceType.iPhone-") &&
        device.isAvailable
      )
        model = { type, runtime, version };
    }
  }
  if (!model) throw Error("No available iPhone runtime");
  const recognize = dir + "/recognize";
  run("xcrun", "swiftc", "scripts/ios-qa-screen.swift", "-o", recognize);
  const id = sim("create", "Savi QA smoke", model.type, model.runtime);
  if (
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
    prior.has(id.toLowerCase())
  )
    throw Error("Unexpected simulator ID");
  try {
    sim("bootstatus", id, "-b");
    sim("install", id, app);
    sim("launch", id, bundle);
    const image = join(dir, "screen.png");
    for (let attempt = 0; attempt < 15; attempt++) {
      await wait(2000);
      sim("io", id, "screenshot", image);
      const words = run(recognize, image).toLowerCase().replace(/\s/g, "");
      if (/saviqa/.test(words) && /stats|downloads|reading/.test(words)) return;
    }
    throw Error("The QA screen never appeared");
  } finally {
    try {
      sim("shutdown", id);
    } finally {
      sim("delete", id);
    }
  }
}

if (isMain(import.meta.url)) {
  if (process.platform !== "darwin") throw Error("Requires macOS and Xcode");
  const dir = mkdtempSync(join(tmpdir(), "savi-ios-"));
  try {
    await runSmoke((tool, ...args) => {
      const step = args[0] === "simctl" && args[1] !== "io" && args[1];
      const timeout = commandTimeout(tool, args);
      if (step) console.log("Simulator step", step, "limit (ms)", timeout);
      const start = performance.now();
      try {
        return execFileSync(tool, args, { encoding: "utf8", timeout });
      } finally {
        if (step) {
          const elapsed = Math.round(performance.now() - start);
          console.log("Simulator elapsed (ms)", step, elapsed);
        }
      }
    }, dir);
    console.log("The iOS simulator rendered the Savi QA toolbar.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
