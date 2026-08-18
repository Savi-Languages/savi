#!/usr/bin/env node
// Build the desktop bundle, refusing to build the WRONG one.
//
//   node scripts/build-desktop.mjs host|macos|windows [--with-app] [extra tauri args...]
//
// `tauri build` always targets the machine it runs on. So `pnpm build:windows`
// on a Mac used to produce `Savi.app` and a `.dmg` — a command that names a
// platform and then quietly delivers another one, which is how you end up
// shipping the wrong file. Tauri cannot cross-compile to Windows from macOS
// anyway (the NSIS/MSI bundlers need Windows, and whisper.cpp needs an MSVC
// toolchain), so the honest behaviour is to stop and say where the build has
// to happen instead.
//
// `host` is the escape hatch for "just build for whatever I'm on".
//
// macOS builds are DMG-ONLY by default. With no `--bundles`, tauri builds both
// macOS targets and leaves `target/release/bundle/macos/Savi.app` behind — a
// ~139MB duplicate of what the DMG already holds, since a DMG is only a
// container wrapping that same .app. It is not scratch state, and nothing in
// the dev loop reads it (`tauri dev` runs target/debug/savi directly and never
// bundles); it is simply the `app` bundle target being requested by
// `"targets": "all"`. Asking for `dmg` alone makes tauri delete it once the DMG
// is sealed — see "Clean up .app if only building dmg or updater" in
// tauri-bundler's bundle.rs. Pass --with-app to keep it, for launching a fresh
// build without mounting the DMG first.
//
// This lives here and NOT in tauri.conf.json because `bundle.targets` is global
// across platforms: pinning it to ["dmg"] would leave `pnpm build:windows` with
// no matching target at all. CI never goes through this script — it drives
// tauri-action with its own bundleArgs (.github/workflows/release-desktop.yml).

import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const PLATFORMS = {
  macos: { node: "darwin", label: "macOS", bundles: ".dmg" },
  windows: { node: "win32", label: "Windows", bundles: ".exe (NSIS) + .msi" },
};

export const USAGE =
  "usage: build-desktop.mjs host|macos|windows [--with-app] [extra tauri args...]";

// Keep the .app beside the .dmg instead of letting tauri clean it up. Consumed
// here and never forwarded — `tauri build` does not know this flag.
export const WITH_APP_FLAG = "--with-app";

function wrongPlatformMessage(requested, wanted, platform) {
  const running =
    Object.values(PLATFORMS).find((p) => p.node === platform)?.label ?? platform;
  return (
    `\n  pnpm build:${requested} builds ${wanted.label} (${wanted.bundles}), and you are on ${running}.\n` +
    `\n  tauri build always targets the machine it runs on, and it cannot\n` +
    `  cross-compile to ${wanted.label}: the bundlers and the whisper.cpp\n` +
    `  toolchain both have to be native. Two ways to get one:\n` +
    `\n    • run this same command on a ${wanted.label} machine` +
    `\n    • merge a PR that bumps the version — CI builds macOS AND Windows\n` +
    `      into a GitHub Release (.github/workflows/release-desktop.yml)\n` +
    `\n  To build for THIS machine instead: pnpm build:desktop\n` +
    `  Details: docs/windows.md\n`
  );
}

// Pure so it can be tested without spawning a ten-minute build.
export function resolveBuildArgs({ requested, forwarded = [], platform }) {
  if (!requested || (requested !== "host" && !PLATFORMS[requested])) {
    return { ok: false, code: 2, message: USAGE };
  }

  const wanted = PLATFORMS[requested];
  if (wanted && platform !== wanted.node) {
    return {
      ok: false,
      code: 1,
      message: wrongPlatformMessage(requested, wanted, platform),
    };
  }

  const keepApp = forwarded.includes(WITH_APP_FLAG);
  const passthrough = forwarded.filter((arg) => arg !== WITH_APP_FLAG);

  const args = ["--filter", "@savi/desktop", "tauri", "build"];
  // `--bundles=dmg`, not `--bundles dmg`: the flag takes a variadic value list,
  // so the space form would swallow the passthrough args that follow it.
  if (platform === "darwin" && !keepApp) args.push("--bundles=dmg");
  args.push(...passthrough);

  return { ok: true, args };
}

// Same `.cmd`-shim handling as scripts/with-env.mjs: npm-installed CLIs are
// shims on Windows that a bare spawn will not find, and `shell: true` would
// mangle the forwarded args.
function run(program, args, { retryBare }) {
  const child = spawn(program, args, { stdio: "inherit" });
  child.on("error", (err) => {
    if (retryBare && err.code === "ENOENT") {
      run("pnpm", args, { retryBare: false });
      return;
    }
    console.error(`build-desktop: could not run ${program}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
}

if (pathToFileURL(process.argv[1] ?? "").href === import.meta.url) {
  const [requested, ...forwarded] = process.argv.slice(2);
  const resolved = resolveBuildArgs({
    requested,
    forwarded,
    platform: process.platform,
  });
  if (!resolved.ok) {
    console.error(resolved.message);
    process.exit(resolved.code);
  }
  const isWindows = process.platform === "win32";
  run(isWindows ? "pnpm.cmd" : "pnpm", resolved.args, { retryBare: isWindows });
}
