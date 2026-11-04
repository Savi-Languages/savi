#!/usr/bin/env node
// Put ffmpeg + ffprobe where `tauri build` will bundle them.
//
//   node scripts/fetch-ffmpeg.mjs [--target <rust-triple>] [--force]
//
// WHY THIS EXISTS. A machine without ffprobe does not fail loudly: the capture
// records every segment perfectly, and then finish_session throws them all
// away, because measuring a segment IS how the daemon proves it is readable.
// The user sees "recorded 2 audio segment(s) and kept none" and a
// subtitles-only episode. Telling people to `winget install ffmpeg` is fine for
// the two of us and unacceptable for anyone we ship to, so the app carries its
// own copy — the one the stitch/condense pipeline was actually tested against.
//
// LICENSING — read before changing the URLs. These are **LGPL** builds, chosen
// deliberately over the GPL ones. LGPL lets a proprietary app ship ffmpeg
// alongside it with far lighter obligations; the GPL builds would put their
// terms on what we distribute. The practical consequence: ffmpeg stays a
// separate executable we invoke as a subprocess, never a library we link, and
// the LGPL notice + a source offer ship with the app. Swapping in a `-gpl`
// build to pick up an extra codec is a licensing decision, not a build tweak.
//
// The binaries are NOT committed (see .gitignore) — they are ~40-70MB each and
// would bloat every clone. CI runs this before tauri-action; a developer runs
// it once, or not at all if they already have ffmpeg on PATH (the daemon falls
// back to PATH when the bundle has none — see savi-daemon's proc::resolve).

import { createWriteStream } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const repoRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");

/** Where tauri.conf.json's `externalBin` entries point. */
export const BIN_DIR = join(
  repoRoot,
  "apps",
  "desktop",
  "src-tauri",
  "binaries",
);

/**
 * One entry per Rust target triple we ship.
 *
 * `tauri build` looks for `<externalBin>-<target-triple><exe-suffix>`, so the
 * files have to carry the triple in their NAME — that is what lets one bundle
 * config serve every platform.
 *
 * Windows DOWNLOADS a prebuilt LGPL binary; macOS BUILDS one. That asymmetry
 * is not a preference — every maintained macOS prebuilt (evermeet,
 * martin-riedl, osxexperts) is configured `--enable-gpl`, verified by reading
 * the configure line embedded in the binaries themselves, and shipping one
 * would put the GPL's terms on what Savi distributes. Compiling an LGPL ffmpeg
 * is the only way to get one, so macOS carries a `build` script instead of a
 * `url`.
 */
export const TARGETS = {
  "x86_64-pc-windows-msvc": {
    url:
      "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest" +
      "/ffmpeg-master-latest-win64-lgpl.zip",
    archive: "zip",
    exeSuffix: ".exe",
  },
  "aarch64-pc-windows-msvc": {
    url:
      "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest" +
      "/ffmpeg-master-latest-winarm64-lgpl.zip",
    archive: "zip",
    exeSuffix: ".exe",
  },
  "aarch64-apple-darwin": {
    build: "scripts/build-ffmpeg-macos.sh",
    exeSuffix: "",
  },
};

/** The tools the daemon actually shells out to for capture + condense. */
export const TOOLS = ["ffmpeg", "ffprobe"];

/**
 * The name `tauri build` expects for a sidecar.
 *
 * Getting this wrong does not fail loudly — tauri simply does not find the
 * sidecar and bundles nothing, so the app ships and then behaves exactly like
 * a machine with no ffmpeg. Hence a named, tested function.
 */
export function sidecarName(tool, target, exeSuffix) {
  return `${tool}-${target}${exeSuffix}`;
}

/** The host's Rust target triple, so a plain run does the useful default. */
export async function hostTarget() {
  return new Promise((ok) => {
    const child = spawn("rustc", ["-vV"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => ok(null));
    child.on("close", () => ok(/^host:\s*(\S+)$/m.exec(out)?.[1] ?? null));
  });
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
  await new Promise((ok, fail) => {
    const file = createWriteStream(dest);
    // Node's fetch body is a web stream; pump it rather than buffering ~70MB.
    const reader = res.body.getReader();
    const pump = () =>
      reader
        .read()
        .then(({ done, value }) =>
          done ? file.end(ok) : (file.write(value), pump()),
        )
        .catch(fail);
    file.on("error", fail);
    pump();
  });
}

/**
 * Unpack with the OS's own tool — bsdtar ships in Windows 10+ and macOS.
 *
 * Run FROM the directory with a bare filename rather than passing absolute
 * paths: GNU tar (which is what Git Bash puts on PATH on Windows) reads
 * `C:\...` as a `host:path` remote spec and fails with "Cannot connect to C".
 * No drive letter in the arguments, no ambiguity, and bsdtar is happy too.
 */
async function unpack(archiveName, cwd) {
  // Windows' own System32\tar.exe is bsdtar, which reads zip. The `tar` that
  // Git Bash puts first on PATH is GNU tar, which does NOT — it reports "this
  // does not look like a tar archive" on a perfectly good zip. Name the
  // system one explicitly rather than depending on PATH order.
  const system32 = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "tar.exe",
  );
  const bin =
    process.platform === "win32" && (await exists(system32)) ? system32 : "tar";
  await new Promise((ok, fail) => {
    const child = spawn(bin, ["-xf", archiveName], { stdio: "inherit", cwd });
    child.on("error", fail);
    child.on("close", (code) =>
      code === 0 ? ok() : fail(new Error(`tar exited ${code}`)),
    );
  });
}

/** Find one named binary anywhere under `dir` — layouts differ per build. */
async function findBinary(dir, name) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = await findBinary(full, name);
      if (hit) return hit;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

/**
 * Make sure this target's sidecars exist, fetching them if not.
 *
 * Called by the build, because `tauri build` treats a missing `externalBin` as
 * a hard error with a message about a file nobody has ever heard of — and the
 * fix is a download we can simply perform. Targets with no configured source
 * (macOS today) are a NO-OP rather than a failure: their config carries no
 * `externalBin`, so there is nothing for tauri to miss, and the daemon falls
 * back to PATH.
 */
export async function ensureSidecars(target) {
  if (!TARGETS[target]) return { skipped: true, target };
  const spec = TARGETS[target];
  const present = await Promise.all(
    TOOLS.map((t) =>
      exists(join(BIN_DIR, sidecarName(t, target, spec.exeSuffix))),
    ),
  );
  if (present.every(Boolean)) return { skipped: false, fetched: false, target };
  await fetchTarget(target, { force: false });
  return { skipped: false, fetched: true, target };
}

export async function fetchTarget(target, { force }) {
  const spec = TARGETS[target];
  if (!spec) {
    const known = Object.keys(TARGETS).join(", ");
    throw new Error(
      `no ffmpeg source configured for ${target}.\n` +
        `  Configured: ${known}\n` +
        `  macOS intentionally resolves ffmpeg from PATH for now (brew ` +
        `install ffmpeg).`,
    );
  }

  await mkdir(BIN_DIR, { recursive: true });
  const wanted = TOOLS.map((t) => ({
    tool: t,
    dest: join(BIN_DIR, sidecarName(t, target, spec.exeSuffix)),
  }));
  if (
    !force &&
    (await Promise.all(wanted.map((w) => exists(w.dest)))).every(Boolean)
  ) {
    console.log(`fetch-ffmpeg: ${target} already present (--force to replace)`);
    return;
  }

  // A target with no prebuilt compiles one instead (macOS — see TARGETS).
  if (spec.build) {
    console.log(
      `fetch-ffmpeg: building ffmpeg for ${target} (no LGPL prebuilt exists)`,
    );
    await new Promise((ok, fail) => {
      const child = spawn(
        "bash",
        [join(repoRoot, spec.build), target, BIN_DIR],
        {
          stdio: "inherit",
          cwd: repoRoot,
        },
      );
      child.on("error", fail);
      child.on("close", (code) =>
        code === 0 ? ok() : fail(new Error(`${spec.build} exited ${code}`)),
      );
    });
    return;
  }

  const work = join(BIN_DIR, `.work-${target}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    const archiveName = `ffmpeg.${spec.archive}`;
    console.log(`fetch-ffmpeg: downloading ${spec.url}`);
    await download(spec.url, join(work, archiveName));
    await unpack(archiveName, work);

    for (const { tool, dest } of wanted) {
      const found = await findBinary(work, `${tool}${spec.exeSuffix}`);
      if (!found)
        throw new Error(
          `${tool}${spec.exeSuffix} not found inside the archive`,
        );
      await rm(dest, { force: true });
      await rename(found, dest);
      await chmod(dest, 0o755); // a no-op on Windows, required on POSIX
      console.log(`fetch-ffmpeg: ${dest.replace(repoRoot, ".")}`);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (fileURLToPath(import.meta.url) === resolvePath(process.argv[1] ?? "")) {
  const argv = process.argv.slice(2);
  const force = argv.includes("--force");
  const at = argv.indexOf("--target");
  const target = at !== -1 ? argv[at + 1] : await hostTarget();
  if (!target) {
    console.error(
      "fetch-ffmpeg: could not determine the host target; pass --target " +
        "<triple>",
    );
    process.exit(2);
  }
  try {
    if (force) {
      await fetchTarget(target, { force });
    } else {
      const result = await ensureSidecars(target);
      // A platform with no configured source is NOT an error: its tauri config
      // carries no externalBin, so there is nothing for the bundler to miss and
      // the daemon falls back to PATH. CI runs this on every matrix leg,
      // macOS included, and must not fail there.
      if (result.skipped) {
        console.log(
          `fetch-ffmpeg: no bundled ffmpeg configured for ${target} — it ` +
            `will resolve from PATH`,
        );
      } else if (!result.fetched) {
        console.log(
          `fetch-ffmpeg: ${target} already present (--force to replace)`,
        );
      }
    }
  } catch (e) {
    console.error(`fetch-ffmpeg: ${e.message}`);
    process.exit(1);
  }
}
