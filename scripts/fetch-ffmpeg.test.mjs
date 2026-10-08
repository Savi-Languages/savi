// node --test scripts/fetch-ffmpeg.test.mjs
//
// The download and unpack are left untested — they need the network and ~70MB.
// What IS tested is the part that fails SILENTLY: the sidecar filename. Tauri
// finds a sidecar by name, so a wrong one is not an error, it is a bundle with
// no ffmpeg in it that behaves exactly like a machine that never had ffmpeg —
// which is the bug this whole thing exists to prevent.

import { test } from "node:test";
import assert from "node:assert/strict";

import { BIN_DIR, TARGETS, TOOLS, sidecarName } from "./fetch-ffmpeg.mjs";

test("a sidecar is named <tool>-<target-triple><exe suffix>", () => {
  assert.equal(
    sidecarName("ffmpeg", "aarch64-pc-windows-msvc", ".exe"),
    "ffmpeg-aarch64-pc-windows-msvc.exe",
  );
  assert.equal(
    sidecarName("ffprobe", "aarch64-apple-darwin", ""),
    "ffprobe-aarch64-apple-darwin",
  );
});

test(
  "every configured target names both " + "tools the daemon shells out to",
  () => {
    // ffprobe is the one that actually loses episodes when missing — it is how
    // a recorded segment is proven readable — so it must never be dropped here.
    assert.ok(TOOLS.includes("ffmpeg"));
    assert.ok(TOOLS.includes("ffprobe"));
  },
);

test(
  "both Windows architectures have a source, " + "since both are released",
  () => {
    assert.ok(TARGETS["x86_64-pc-windows-msvc"], "x64");
    assert.ok(
      TARGETS["aarch64-pc-windows-msvc"],
      "arm64 — this repo's own dev machine",
    );
  },
);

test(
  "every configured source is an LGPL build, " + "which is a licensing promise",
  () => {
    // Swapping in a -gpl build to gain a codec would change what we may ship.
    for (const [target, spec] of Object.entries(TARGETS)) {
      if (spec.url) {
        assert.match(
          spec.url,
          /-lgpl/,
          `${target} must come from an LGPL build`,
        );
        assert.ok(
          spec.url.startsWith("https://"),
          `${target} must be fetched over TLS`,
        );
      } else {
        // A target with no LGPL prebuilt compiles one; the script is what
        // enforces --disable-gpl, and it refuses to emit a GPL build.
        assert.ok(spec.build, `${target} needs either a url or a build script`);
      }
    }
  },
);

test("macOS builds from source, because no LGPL prebuilt exists for it", () => {
  const mac = TARGETS["aarch64-apple-darwin"];
  assert.ok(mac, "the only macOS target the release matrix builds");
  assert.equal(
    mac.url,
    undefined,
    "downloading a prebuilt would mean shipping GPL",
  );
  assert.match(mac.build, /build-ffmpeg-macos\.sh$/);
  assert.equal(mac.exeSuffix, "", "no .exe on a Mach-O binary");
});

test("Windows targets carry the .exe suffix tauri will look for", () => {
  for (const [target, spec] of Object.entries(TARGETS)) {
    if (target.includes("windows")) assert.equal(spec.exeSuffix, ".exe");
  }
});

test("the binaries land where tauri.windows.conf.json points", () => {
  // externalBin says "binaries/ffmpeg", relative to src-tauri.
  assert.match(
    BIN_DIR.replace(/\\/g, "/"),
    /apps\/desktop\/src-tauri\/binaries$/,
  );
});
