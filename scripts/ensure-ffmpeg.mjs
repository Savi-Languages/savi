#!/usr/bin/env node
// Make sure the bundled ffmpeg/ffprobe are on disk before anything compiles
// the desktop crate.
//
//   node scripts/ensure-ffmpeg.mjs
//
// WHY IT IS NOT LEFT TO THE DEVELOPER. Tauri validates `externalBin` inside
// its BUILD SCRIPT, so a missing sidecar fails every compile of the desktop
// crate — `tauri dev` and a bare `cargo check` alike — with:
//
//   resource path `binaries/ffmpeg-aarch64-apple-darwin` doesn't exist
//
// which names a file that has never existed on that machine and does not
// mention `pnpm fetch:ffmpeg`. `build:*` already called this; the dev commands
// did not, so a fresh clone's first `pnpm dev:local:desktop` failed on it.
//
// Cheap by design: `ensureSidecars` returns without doing anything when both
// binaries are present, which is every run after the first. The first run is
// NOT cheap on macOS — there is no LGPL prebuilt, so it compiles one (see
// fetch-ffmpeg.mjs) — hence the log line before it starts, rather than a
// silent multi-minute pause that reads like a hang.

import { ensureSidecars, hostTarget } from "./fetch-ffmpeg.mjs";

/**
 * @returns {Promise<{ok: true} | {ok: false, message: string}>}
 *
 * Never exits the process itself: the callers differ (build-desktop.mjs has
 * already printed its own context, the CLI below has not), and a helper that
 * kills the process cannot be tested. Dependencies are injectable for the same
 * reason — the real ones need the network and ~70MB.
 */
export async function ensureBundledFfmpeg({
  ensure = ensureSidecars,
  host = hostTarget,
  log = console.log,
} = {}) {
  const target = await host();
  if (!target) {
    // Not fatal: an unrecognised host has no configured sidecar either, and
    // the daemon resolves ffmpeg from PATH.
    log(
      "ensure-ffmpeg: could not determine the host target — ffmpeg will " +
        "resolve from PATH"",
    );
    return { ok: true };
  }

  let result;
  try {
    result = await ensure(target);
  } catch (e) {
    return {
      ok: false,
      message:
        `ensure-ffmpeg: could not fetch ffmpeg for ${target}: ${e.message}\n` +
        "  Run `pnpm fetch:ffmpeg` once you have network, or drop the " +
          "binaries into\n"" +
        "  apps/desktop/src-tauri/binaries/ yourself (see " +
          "scripts/fetch-ffmpeg.mjs)."",
    };
  }

  if (result.skipped) {
    log(`ensure-ffmpeg: no bundled ffmpeg for ${target} — it will use PATH`);
  } else if (result.fetched) {
    log("ensure-ffmpeg: fetched the bundled ffmpeg/ffprobe");
  }
  return { ok: true };
}

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const result = await ensureBundledFfmpeg();
  if (!result.ok) {
    console.error(result.message);
    process.exit(1);
  }
}
