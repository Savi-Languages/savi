// node --test scripts/build-desktop.test.mjs
//
// Exercise platform selection and the production Vite configuration before
// a build starts fetching binaries or invoking a native toolchain.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  findApiUrl,
  resolveBuildArgs,
  USAGE,
  WITH_APP_FLAG,
} from "./build-desktop.mjs";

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

// --- the cloud base URL the bundle cannot work without ---------------------

const key = "VITE_SAVI_API_URL";
function fixture(t, files = {}, value) {
  const dir = mkdtempSync(join(tmpdir(), "savi-desktop-env-"));
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content);
  return dir;
}

test("reads the native build's environment", async (t) => {
  const dir = fixture(t, {}, "https://example.test");
  assert.equal((await findApiUrl(dir)).found, true);
});

test("reads production-only URLs and expands Vite variables", async (t) => {
  const dir = fixture(t, {
    ".env": "APP_TEST_BACKEND=https://example.test",
    ".env.production.local": key + '="${APP_TEST_BACKEND}"',
  });
  assert.equal((await findApiUrl(dir)).found, true);
});

test("rejects an empty production override of a configured URL", async (t) => {
  const dir = fixture(t, {
    ".env.local": key + "=https://example.test",
    ".env.production.local": key + '=""',
  });
  assert.equal((await findApiUrl(dir)).found, false);
});

test("a blank environment override reaches the bundle as blank", async (t) => {
  const dir = fixture(t, { ".env": key + "=https://example.test" }, "   ");
  assert.equal((await findApiUrl(dir)).found, false);
});

test("when it is missing the message names the symptom and fix", async (t) => {
  const dir = fixture(t, { ".env": "# " + key + "=https://example.test" });
  const r = await findApiUrl(dir);
  assert.equal(r.found, false);
  // The symptom is what a developer actually sees; the fix is one line.
  assert.match(r.message, /Loading/);
  assert.match(r.message, /\.env\.local/);
  assert.match(r.message, /dev:\*:desktop` is unaffected/);
});
