#!/usr/bin/env node
// Reproducible bundled native builds; QA and normal installs use distinct IDs.
import { spawnSync } from "node:child_process";
import { mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const args = process.argv.slice(2),
  qa = args.includes("--qa");
const target = args.find((a) => !a.startsWith("--")) ?? "all";
if (!["ios", "ios-device", "android", "all"].includes(target))
  throw Error(
    "Usage: node apps/mobile/scripts/build.mjs [ios|ios-device|android|all] " +
      "[--qa]",
  );
if (target !== "android" && process.platform !== "darwin")
  throw Error(
    "iOS requires macOS with Xcode. Use pnpm build:android on this host.",
  );
if (target === "ios-device" && !process.env.SAVI_DEVELOPMENT_TEAM)
  throw Error(
    "Set SAVI_DEVELOPMENT_TEAM to an existing Apple development team.",
  );
const mode = qa ? "qa" : "app",
  bundle = "com.savilanguages.mobile" + (qa ? ".qa" : "");
const output = resolve(root, "artifacts/mobile", mode);
mkdirSync(output, { recursive: true });
const env = { ...process.env, VITE_SAVI_MOBILE_QA: qa ? "1" : "0" };
function run(cmd, args, cwd = root) {
  // These two build tools ship as batch files on Windows. Their arguments
  // are fixed by this script. Keep native executables on the direct path.
  const batch =
    process.platform === "win32" && (cmd === "pnpm" || cmd === "./gradlew");
  const program = batch ? process.env.ComSpec || "cmd.exe" : cmd;
  const argv = batch
    ? ["/d", "/c", cmd === "./gradlew" ? "gradlew.bat" : "pnpm", ...args]
    : args;
  const r = spawnSync(program, argv, { cwd, env, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}
run("pnpm", ["--filter", "@savi/mobile", "sync"]);
if (target === "android" || target === "all") {
  run("node", ["apps/mobile/scripts/ensure-whisper.mjs"]);
  run(
    "./gradlew",
    [...(qa ? ["-PsaviQa"] : []), "assembleDebug"],
    resolve(root, "apps/mobile/android"),
  );
  copyFileSync(
    resolve(
      root,
      "apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk",
    ),
    resolve(output, "Savi-" + mode + "-debug.apk"),
  );
}
if (target === "ios" || target === "ios-device" || target === "all") {
  const device = target === "ios-device";
  const derived = resolve(
    root,
    ".test-runtime/native-" + (device ? (qa ? "qa-device" : "device") : mode),
  );
  run("xcodebuild", [
    "-project",
    "apps/mobile/ios/App/App.xcodeproj",
    "-scheme",
    "App",
    "-configuration",
    "Debug",
    "-sdk",
    device ? "iphoneos" : "iphonesimulator",
    "-derivedDataPath",
    derived,
    "CODE_SIGNING_ALLOWED=YES",
    ...(device
      ? [
          "CODE_SIGN_IDENTITY=Apple Development",
          "DEVELOPMENT_TEAM=" + env.SAVI_DEVELOPMENT_TEAM,
        ]
      : ["CODE_SIGN_IDENTITY=-"]),
    "SAVI_BUNDLE_ID=" + bundle,
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS=" + (qa ? "DEBUG SAVI_QA" : "DEBUG"),
    "SAVI_APP_NAME=" + (qa ? "Soak QA" : "Soak"),
    "SAVI_URL_SCHEME=" + (qa ? "savi-qa" : "savi"),
    "build",
  ]);
  if (device) {
    const payload = resolve(derived, "ipa/Payload");
    mkdirSync(payload, { recursive: true });
    run("ditto", [
      resolve(derived, "Build/Products/Debug-iphoneos/App.app"),
      resolve(payload, "Savi.app"),
    ]);
    run("ditto", [
      "-c",
      "-k",
      "--keepParent",
      payload,
      resolve(output, "Savi-" + mode + "-development.ipa"),
    ]);
  } else
    run("ditto", [
      "-c",
      "-k",
      "--keepParent",
      resolve(derived, "Build/Products/Debug-iphonesimulator/App.app"),
      resolve(output, "Savi-" + mode + "-simulator.zip"),
    ]);
}
console.log(
  `Artifacts: ${output}\nBundle: ${bundle}\nVersion: ` +
    JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version,
);
