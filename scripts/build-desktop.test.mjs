// node --test scripts/build-desktop.test.mjs
//
// Covers argument resolution only — the part that decides WHICH bundles tauri
// produces. Running the real build takes ~10 minutes and needs a native
// toolchain, so the spawn itself stays untested; `resolveBuildArgs` is pure
// precisely so the interesting decisions are not.

import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveBuildArgs, USAGE, WITH_APP_FLAG } from "./build-desktop.mjs";

const BASE = ["--filter", "@savi/desktop", "tauri", "build"];
const DMG_ONLY = "--bundles=dmg";

test("a macOS build asks for dmg only, so tauri cleans up the .app", () => {
  const { ok, args } = resolveBuildArgs({
    requested: "macos",
    forwarded: [],
    platform: "darwin",
  });
  assert.equal(ok, true);
  assert.deepEqual(args, [...BASE, DMG_ONLY]);
});

test("--with-app keeps the .app and is never forwarded to tauri", () => {
  const { ok, args } = resolveBuildArgs({
    requested: "macos",
    forwarded: [WITH_APP_FLAG],
    platform: "darwin",
  });
  assert.equal(ok, true);
  assert.deepEqual(args, BASE);
  assert.ok(!args.includes(WITH_APP_FLAG), "tauri does not know --with-app");
});

test("host builds on a Mac are dmg-only too", () => {
  const { args } = resolveBuildArgs({
    requested: "host",
    forwarded: [],
    platform: "darwin",
  });
  assert.deepEqual(args, [...BASE, DMG_ONLY]);
});

test("Windows builds never ask for dmg", () => {
  const { args } = resolveBuildArgs({
    requested: "windows",
    forwarded: [],
    platform: "win32",
  });
  assert.deepEqual(args, BASE);
});

test("--with-app is a no-op off macOS but is still stripped", () => {
  const { args } = resolveBuildArgs({
    requested: "windows",
    forwarded: [WITH_APP_FLAG],
    platform: "win32",
  });
  assert.deepEqual(args, BASE);
});

test("passthrough args survive and stay after the bundles flag", () => {
  const { args } = resolveBuildArgs({
    requested: "macos",
    forwarded: ["--verbose", "--target", "aarch64-apple-darwin"],
    platform: "darwin",
  });
  assert.deepEqual(args, [
    ...BASE,
    DMG_ONLY,
    "--verbose",
    "--target",
    "aarch64-apple-darwin",
  ]);
});

test("building the wrong platform is refused before any bundling", () => {
  const result = resolveBuildArgs({
    requested: "macos",
    forwarded: [],
    platform: "win32",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
  assert.match(result.message, /builds macOS/);
  assert.match(result.message, /you are on Windows/);
});

test("an unknown target is a usage error", () => {
  const result = resolveBuildArgs({
    requested: "linux",
    forwarded: [],
    platform: "linux",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 2);
  assert.equal(result.message, USAGE);
});

test("a missing target is a usage error", () => {
  const result = resolveBuildArgs({ forwarded: [], platform: "darwin" });
  assert.equal(result.ok, false);
  assert.equal(result.code, 2);
});
