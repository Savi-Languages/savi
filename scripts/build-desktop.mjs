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

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { ensureSidecars, hostTarget } from "./fetch-ffmpeg.mjs";
import { spawnTool } from "./spawn-tool.mjs";
import { applyWinArmToolchain } from "./win-arm-toolchain.mjs";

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

/**
 * Is VITE_SAVI_API_URL going to reach the bundle?
 *
 * The desktop has no same-origin proxy, so the cloud base URL must be baked in
 * at build time. Without it `api.setBaseUrl("")` falls back to the webview's
 * own origin, every cloud call fails, `loadCaptureConsent` leaves consent
 * `unknown`, and <AuthGate> sits on "Loading…" forever — a bundle that builds
 * cleanly, installs cleanly, and then never gets past its first screen, with no
 * devtools in a release build to say why.
 *
 * `pnpm dev:*:desktop` never hits this: with-env.mjs supplies the variable, so
 * only the bundle can be missing it. CI supplies it too (release-desktop.yml),
 * which is why this check can be fatal without breaking releases.
 *
 * Vite reads its own .env chain, so the value being absent from process.env
 * proves nothing — the files have to be consulted the way Vite would.
 */
export function findApiUrl({ env = {}, readFile }) {
  if (env.VITE_SAVI_API_URL?.trim()) return { found: true, from: "the environment" };
  // Highest precedence last, matching Vite: .env.local overrides .env.
  const candidates = ["apps/.env", "apps/desktop/.env", "apps/desktop/.env.local"];
  for (const file of candidates) {
    const contents = readFile(file);
    if (!contents) continue;
    for (const line of contents.split(/\r?\n/)) {
      const m = /^\s*VITE_SAVI_API_URL\s*=\s*(.*)$/.exec(line);
      if (m && m[1].trim().replace(/^["']|["']$/g, "")) return { found: true, from: file };
    }
  }
  return {
    found: false,
    message:
      "build-desktop: VITE_SAVI_API_URL is not set, and the desktop bundle cannot work without it.\n" +
      "  The app would build and install, then sit on \"Loading…\" forever: with no cloud\n" +
      "  base URL every request goes to the webview's own origin, so the consent load never\n" +
      "  resolves and <AuthGate> never advances. A release build has no devtools to show it.\n" +
      "\n" +
      "  Fix, per apps/desktop/.env.example:\n" +
      "    echo VITE_SAVI_API_URL=https://savi.tianxiaocao.com > apps/desktop/.env.local\n" +
      "\n" +
      "  (`pnpm dev:*:desktop` is unaffected — with-env.mjs supplies it there.)",
  };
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
  // Checked before the toolchain work below, so the cheap failure comes first.
  const apiUrl = findApiUrl({
    env: process.env,
    readFile: (f) => {
      try {
        return readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
      } catch {
        return null;
      }
    },
  });
  if (!apiUrl.found) {
    console.error(apiUrl.message);
    process.exit(1);
  }
  console.log(`build-desktop: cloud URL from ${apiUrl.from}`);

  // The bundled ffmpeg/ffprobe. Fetched here rather than left to the developer
  // because tauri reports a missing externalBin as an error naming a file that
  // has never existed on their disk, and the remedy is simply a download.
  const target = await hostTarget();
  if (target) {
    const sidecars = await ensureSidecars(target).catch((e) => {
      console.error(
        `build-desktop: could not fetch ffmpeg for ${target}: ${e.message}\n` +
          "  Run `pnpm fetch:ffmpeg` once you have network, or drop the binaries into\n" +
          "  apps/desktop/src-tauri/binaries/ yourself (see scripts/fetch-ffmpeg.mjs).",
      );
      process.exit(1);
    });
    if (sidecars.skipped) {
      // macOS today: no LGPL source settled on, so it keeps resolving ffmpeg
      // from PATH exactly as before.
      console.log(`build-desktop: no bundled ffmpeg for ${target} — it will use PATH`);
    } else if (sidecars.fetched) {
      console.log("build-desktop: fetched the bundled ffmpeg/ffprobe");
    }
  }
  // Windows on Arm cannot build whisper.cpp with MSVC; fill the gaps in before
  // handing over, or the failure lands ten minutes deep in a CMake error.
  const env = applyWinArmToolchain({ ...process.env }, { label: "build-desktop" });
  spawnTool("pnpm", resolved.args, { env });
}
