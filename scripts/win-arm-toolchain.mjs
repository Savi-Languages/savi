#!/usr/bin/env node
// The C toolchain Windows-on-Arm needs, worked out once and applied for you.
//
// On x64 Windows the VS C++ workload plus CMake is the whole story. On Arm it
// is not: whisper.cpp will not build with MSVC, and every way it fails does so
// AFTER a long compile, in a message that names something other than the cause.
// `docs/windows.md` has the full reasoning; the short version is four things:
//
//   1. ggml hard-refuses MSVC on Arm ("MSVC is not supported for ARM, use
//      clang"), so CC/CXX must be clang-cl. clang-cl is MSVC-ABI, so the Rust
//      target stays `-msvc` and linking is unchanged.
//   2. CC/CXX alone never reach CMake. cmake-rs only passes -DCMAKE_C_COMPILER
//      when the generator is Ninja; under the default Visual Studio generator
//      it is dropped and CMake re-detects MSVC, straight back into (1).
//   3. bindgen 0.71 (pinned by whisper-rs-sys 0.13) mis-reads whisper.h under
//      libclang 22 and emits `whisper_full_params` as a forward declaration,
//      so the crate dies at "attempt to compute 1_usize - 264_usize". It needs
//      an OLDER libclang than the clang-cl doing the compiling — which is fine,
//      because the two are independent, and necessary, because MSVC 14.5x's
//      STL static-asserts "Clang 20 or newer".
//   4. Clang 22 makes -Wincompatible-pointer-types an error, which ggml's
//      uint16_t/__fp16 pun trips whenever _MSC_VER is defined.
//
// Anything already set in the environment wins — this fills gaps, it does not
// overrule a developer who has an opinion. (3) and the resource-dir check
// cannot be discovered reliably on an arbitrary machine, so those are read
// from SAVI_LIBCLANG_PATH / SAVI_CLANG_RESOURCE_DIR and merely WARNED about
// when absent, loudly and up front, rather than ten minutes into a build.

import { existsSync, readdirSync } from "node:fs";
// win32 semantics EXPLICITLY, not the host's. Everything here reasons about a
// Windows machine's PATH, but the tests run wherever CI runs — and on macOS the
// default export is POSIX, where the separator is ":" and dirname of
// "C:\...\clang-cl.exe" is "." because backslashes are ordinary characters.
// That made these functions produce nonsense off Windows, which the tests then
// failed on.
import { win32 as winPath } from "node:path";
const { delimiter, dirname, join } = winPath;

/** Flag the dev/build wrappers consume; never forwarded to the child. */
export const WIN_TOOLCHAIN_FLAG = "--win-toolchain";

const FP16_PUN_FLAG = "-Wno-error=incompatible-pointer-types";

/** bindgen 0.71 reads headers correctly up to this clang major, not past it. */
export const BINDGEN_MAX_CLANG_MAJOR = 21;

/**
 * Is this an Arm64 Windows machine?
 *
 * `process.arch` alone is not enough: an x64 Node running under emulation —
 * which is exactly what a Nodist-style install gives you here — reports "x64"
 * on hardware that is very much Arm. Windows still tells the truth in
 * PROCESSOR_ARCHITEW6432, which is set only for emulated processes.
 */
export function isWindowsOnArm({ platform, arch, env = {} }) {
  if (platform !== "win32") return false;
  if (arch === "arm64") return true;
  return (env.PROCESSOR_ARCHITEW6432 ?? "").toUpperCase() === "ARM64";
}

/** PATH is spelled "Path" on Windows; find whichever case this env used. */
function pathKeyOf(env) {
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * Work out the environment additions, given what was found on disk.
 *
 * Pure, so the interesting decisions are testable without an LLVM install:
 * `found` is whatever `discover()` dug up, and everything else comes from the
 * caller. Returns `{ applies, env, warnings, error }` — `error` is fatal and
 * means the caller should stop rather than start a doomed build.
 */
export function resolveWinArmToolchain({
  platform,
  arch,
  env = {},
  found = {},
}) {
  if (!isWindowsOnArm({ platform, arch, env })) {
    return { applies: false, env: {}, warnings: [] };
  }

  const additions = {};
  const warnings = [];
  const pathDirs = [];
  const { clangCl, ninjaDir, libclangDir, libclangMajor, resourceDir } = found;

  // (1) The compiler.
  if (!env.CC && !env.CXX) {
    if (!clangCl) {
      return {
        applies: true,
        env: {},
        warnings,
        error:
          "clang-cl not found, and ggml cannot be built for Arm with MSVC.\n" +
          "  Install LLVM (winget install LLVM.LLVM), or set CC/CXX " +
            "yourself.\n"" +
          "  See docs/windows.md → Windows on Arm needs a different C " +
            "toolchain."",
      };
    }
    // Forward slashes: this ends up in CMake's cache, where a backslash reads
    // as an escape.
    const compiler = clangCl.replace(/\\/g, "/");
    additions.CC = compiler;
    additions.CXX = compiler;
  }

  // An absolute CC is not enough. cc-rs runs a "compiler family detection" step
  // that invokes plain `clang` BY NAME, so every other cc-rs crate in the tree
  // — ring, for one — fails with `ToolNotFound: failed to find tool "clang"`
  // unless the LLVM bin directory is reachable on PATH.
  //
  // This sits OUTSIDE the branch above on purpose. The need follows from
  // clang-cl being the compiler, NOT from us having been the one to choose it:
  // a developer with CC already exported (or persisted as a Windows user
  // variable) skips that branch entirely and would otherwise hit exactly the
  // ring failure this exists to prevent.
  const compilerInUse = env.CC ?? additions.CC ?? clangCl;
  if (compilerInUse && /[\\/]/.test(compilerInUse)) {
    pathDirs.push(dirname(compilerInUse.replace(/\//g, "\\")));
  }

  // (2) The generator, without which (1) is silently thrown away.
  if (!env.CMAKE_GENERATOR) {
    if (!ninjaDir) {
      return {
        applies: true,
        env: {},
        warnings,
        error:
          "ninja not found. Without the Ninja generator cmake-rs never " +
            "passes\n"" +
          "  CMAKE_C_COMPILER, CMake falls back to MSVC, and ggml refuses to " +
            "build.\n"" +
          "  Install it (winget install Ninja-build.Ninja) or set " +
            "CMAKE_GENERATOR."",
      };
    }
    additions.CMAKE_GENERATOR = "Ninja";

    // CMake looks the generator's backend up on PATH, so it has to be there
    // too — not merely known to us.
    pathDirs.push(ninjaDir);
  }

  // One PATH edit for both, skipping whatever is already reachable.
  if (pathDirs.length) {
    const key = pathKeyOf(env);
    const current = env[key] ?? "";
    const present = new Set(
      current
        .split(delimiter)
        .map((entry) => entry.toLowerCase().replace(/[\\/]+$/, "")),
    );
    const missing = pathDirs.filter(
      (dir) => !present.has(dir.toLowerCase().replace(/[\\/]+$/, "")),
    );
    if (missing.length)
      additions[key] = [...missing, current].filter(Boolean).join(delimiter);
  }

  // (3) bindgen's libclang, which must be older than the compiler above.
  if (!env.LIBCLANG_PATH) {
    if (libclangDir) {
      additions.LIBCLANG_PATH = libclangDir;
    } else if (
      libclangMajor === undefined ||
      libclangMajor > BINDGEN_MAX_CLANG_MAJOR
    ) {
      const which =
        libclangMajor === undefined
          ? "the installed libclang's version could not be read"
          : `the only libclang found is ${libclangMajor}.x`;
      warnings.push(
        `${which}, and bindgen 0.71 mis-reads\n` +
          "  whisper.h from 22 on — expect whisper-rs-sys to fail at\n" +
          '  "attempt to compute 1_usize - 264_usize, which would " +
            "overflow".\n"' +
          `  Point SAVI_LIBCLANG_PATH at a libclang ${BINDGEN_MAX_CLANG_MAJOR}.x or older.`,
      );
    }
  }

  // A clang whose own resource headers are gone reports it as undeclared NEON
  // intrinsics, naming neither the headers nor the install that lost them.
  if (found.resourceHeadersOk === false && !resourceDir) {
    warnings.push(
      "this clang-cl has no resource headers (lib/clang/<major>/include), " +
        "so\n"" +
        "  arm_neon.h is unreachable and ggml will fail with undeclared " +
          "fp16\n"" +
        "  intrinsics. Repair the LLVM install, or point\n" +
        "  SAVI_CLANG_RESOURCE_DIR at a copy that still has them.",
    );
  }

  // (4) ggml's fp16 pun, which clang 22 rejects outright.
  for (const key of ["CFLAGS", "CXXFLAGS"]) {
    const current = env[key] ?? "";
    if (current.includes(FP16_PUN_FLAG)) continue;
    const parts = [current, FP16_PUN_FLAG];
    // A clang whose own resource headers are missing cannot find arm_neon.h,
    // and reports it as undeclared NEON intrinsics rather than a missing file.
    if (resourceDir)
      parts.push(`-resource-dir=${resourceDir.replace(/\\/g, "/")}`);
    additions[key] = parts.filter(Boolean).join(" ");
  }

  return { applies: true, env: additions, warnings };
}

/** First `name` found in PATH, or null. */
function whichExe(name, env) {
  const entries = (env[pathKeyOf(env)] ?? "").split(delimiter).filter(Boolean);
  for (const entry of entries) {
    const candidate = join(entry.replace(/^"|"$/g, ""), name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The `lib/clang/<major>` under an LLVM root, newest first. */
function clangMajorsIn(llvmRoot) {
  try {
    return readdirSync(join(llvmRoot, "lib", "clang"))
      .map((entry) => Number.parseInt(entry, 10))
      .filter((major) => Number.isInteger(major))
      .sort((a, b) => b - a);
  } catch {
    return [];
  }
}

/** Look for the pieces on disk. Impure by nature; kept apart for that reason. */
export function discover(env = process.env) {
  const programFiles = env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

  const clangCl =
    [
      env.SAVI_CLANG_CL,
      join(programFiles, "LLVM", "bin", "clang-cl.exe"),
      join(programFilesX86, "LLVM", "bin", "clang-cl.exe"),
    ]
      .filter(Boolean)
      .find((candidate) => existsSync(candidate)) ??
    whichExe("clang-cl.exe", env);

  const ninjaExe = env.SAVI_NINJA ?? whichExe("ninja.exe", env);
  const ninjaDir = ninjaExe ? dirname(ninjaExe) : null;

  // The LLVM whose clang-cl we picked: <root>/bin/clang-cl.exe → <root>.
  const llvmRoot = clangCl ? dirname(dirname(clangCl)) : null;
  const [libclangMajor] = llvmRoot ? clangMajorsIn(llvmRoot) : [];

  // A clang-cl whose resource headers are missing cannot compile ggml at all;
  // SAVI_CLANG_RESOURCE_DIR is the way to point it at a copy that survived.
  const bundledResourceDir =
    llvmRoot && libclangMajor !== undefined
      ? join(llvmRoot, "lib", "clang", String(libclangMajor))
      : null;
  const resourceHeadersOk = Boolean(
    bundledResourceDir &&
    existsSync(join(bundledResourceDir, "include", "arm_neon.h")),
  );
  const resourceDir = resourceHeadersOk
    ? null
    : (env.SAVI_CLANG_RESOURCE_DIR ?? null);

  return {
    clangCl: clangCl ?? null,
    ninjaDir,
    libclangDir: env.SAVI_LIBCLANG_PATH ?? null,
    libclangMajor,
    resourceDir,
    resourceHeadersOk,
  };
}

/**
 * Fold the additions into `env` and say what happened. Returns the same object
 * for convenience. Exits the process on a fatal gap, because every one of them
 * otherwise surfaces as a CMake or rustc error that names the wrong thing.
 */
export function applyWinArmToolchain(env, { label = "win-toolchain" } = {}) {
  const resolved = resolveWinArmToolchain({
    platform: process.platform,
    arch: process.arch,
    env,
    found: discover(env),
  });
  if (!resolved.applies) return env;

  if (resolved.error) {
    console.error(`${label}: ${resolved.error}`);
    process.exit(1);
  }
  for (const warning of resolved.warnings) {
    console.warn(`${label}: warning: ${warning}`);
  }

  Object.assign(env, resolved.env);
  const named = Object.keys(resolved.env).filter(
    (k) => k.toUpperCase() !== "PATH",
  );
  if (named.length) {
    console.log(`${label}: Windows on Arm — set ${named.sort().join(", ")}`);
  }
  return env;
}
