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
if (!["ios", "android", "all"].includes(target))
  throw Error(
    "Usage: node apps/mobile/scripts/build.mjs [ios|android|all] [--qa]",
  );
const mode = qa ? "qa" : "app",
  bundle = "com.savilanguages.mobile" + (qa ? ".qa" : "");
const output = resolve(root, "artifacts/mobile", mode);
mkdirSync(output, { recursive: true });
const env = { ...process.env, VITE_SAVI_MOBILE_QA: qa ? "1" : "0" };
function run(cmd, args, cwd = root) {
  const r = spawnSync(cmd, args, { cwd, env, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}
run("pnpm", ["--filter", "@savi/mobile", "sync"]);
if (target === "android" || target === "all") {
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
if (target === "ios" || target === "all") {
  const derived = resolve(root, ".test-runtime/native-" + mode);
  run("xcodebuild", [
    "-project",
    "apps/mobile/ios/App/App.xcodeproj",
    "-scheme",
    "App",
    "-configuration",
    "Debug",
    "-sdk",
    "iphonesimulator",
    "-derivedDataPath",
    derived,
    "CODE_SIGNING_ALLOWED=YES",
    "CODE_SIGN_IDENTITY=-",
    "PRODUCT_BUNDLE_IDENTIFIER=" + bundle,
    "SAVI_APP_NAME=" + (qa ? "Savi QA" : "Savi"),
    "SAVI_URL_SCHEME=" + (qa ? "savi-qa" : "savi"),
    "build",
  ]);
  run("ditto", [
    "-c",
    "-k",
    "--keepParent",
    resolve(derived, "Build/Products/Debug-iphonesimulator/App.app"),
    resolve(output, "Savi-" + mode + "-simulator.zip"),
  ]);
}
console.log(
  `Artifacts: ${output}\nBundle: ${bundle}\nVersion: ${JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version}`,
);
