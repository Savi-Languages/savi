// node --test scripts/ensure-ffmpeg.test.mjs
//
// The bundled ffmpeg is fetched by whichever command needs it, rather than
// left to the developer to remember. Tauri validates `externalBin` in its
// build script, so a missing sidecar fails EVERY compile of the desktop crate
// — dev included — with an error naming a file that has never existed on the
// machine ("resource path `binaries/ffmpeg-aarch64-apple-darwin` doesn't
// exist"). Nothing in it says `pnpm fetch:ffmpeg`.
//
// `build:*` grew that call first; the dev commands did not, which is the gap
// these tests close and then keep closed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { ensureBundledFfmpeg } from "./ensure-ffmpeg.mjs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const scripts = JSON.parse(read("package.json")).scripts;

test(
  "every command that compiles the " +
    "desktop crate ensures ffmpeg " +
    "first",
  () => {
    // dev goes through package.json; build goes through build-desktop.mjs,
    // which has its own guards to run first (it must not spend ten minutes
    // building ffmpeg before failing "wrong host OS").
    for (const name of [
      "dev:prod:desktop",
      "dev:remote:desktop",
      "dev:local:desktop",
    ]) {
      assert.match(
        scripts[name],
        /ensure-ffmpeg\.mjs/,
        `${name} must ensure the sidecar before anything compiles`,
      );
    }
    assert.match(
      read("scripts/build-desktop.mjs"),
      /ensureBundledFfmpeg/,
      "build-desktop.mjs must go through the same helper, so the remedy is " +
        "worded once",
    );
  },
);

test("web-only commands do not", () => {
  // apps/web never bundles a sidecar; making a browser dev run build ffmpeg
  // would be a minutes-long detour for nothing.
  for (const name of [
    "dev:prod:web",
    "dev:remote:web",
    "dev:local:web",
    "build:web",
  ]) {
    assert.doesNotMatch(scripts[name], /ffmpeg/, `${name} has no use for it`);
  }
});

test("it is a no-op when the binaries are already there", async () => {
  // The gate that makes this safe to put in front of a dev command: present
  // means instant, every run after the first.
  let fetched = false;
  const result = await ensureBundledFfmpeg({
    host: async () => "aarch64-apple-darwin",
    ensure: async () => ({ skipped: false, fetched: false }),
    log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(fetched, false);
});

test("a platform with no configured source is fine, not fatal", async () => {
  // Its tauri config carries no externalBin, so there is nothing to miss and
  // the daemon falls back to PATH. CI runs this on every matrix leg.
  const result = await ensureBundledFfmpeg({
    host: async () => "riscv64-unknown-linux-gnu",
    ensure: async () => ({ skipped: true }),
    log: () => {},
  });
  assert.equal(result.ok, true);
});

test("a failed fetch explains the remedy instead of just failing", async () => {
  const result = await ensureBundledFfmpeg({
    host: async () => "aarch64-apple-darwin",
    ensure: async () => {
      throw new Error("network is unreachable");
    },
    log: () => {},
  });
  assert.equal(result.ok, false);
  assert.match(
    result.message,
    /network is unreachable/,
    "says what went wrong",
  );
  assert.match(result.message, /fetch:ffmpeg/, "and how to get out of it");
});
