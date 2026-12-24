#!/usr/bin/env node
// Run one of this repo's bash scripts, from any OS and any shell.
//
//   node scripts/run-sh.mjs <script.sh> [args...]
//
// The dev scripts (`dev-local.sh`, `sync-worktree-env.sh`) are bash, and
// staying bash is the point: they are long, they are the ones both builders
// read, and a PowerShell twin would drift from them within a week. Windows
// can run them — Git for Windows ships bash — but pnpm executes package.json
// scripts through cmd.exe, which cannot. This finds a bash and hands over.
//
// Requires Git for Windows (or WSL, or MSYS2) on Windows. That is not much of
// an ask for a checkout that already needs git.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  WIN_TOOLCHAIN_FLAG,
  applyWinArmToolchain,
} from "./win-arm-toolchain.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Bash on PATH first; then where Git for Windows puts it. */
function findBash() {
  if (process.platform !== "win32") return "bash";
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 =
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const candidates = [
    process.env.SAVI_BASH,
    `${programFiles}\\Git\\bin\\bash.exe`,
    `${programFilesX86}\\Git\\bin\\bash.exe`,
    `${process.env.LOCALAPPDATA ?? ""}\\Programs\\Git\\bin\\bash.exe`,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  // Not found on disk: fall through to PATH and let the spawn error say so.
  return "bash";
}

// `--win-toolchain` first, if present: fill in the Windows-on-Arm C toolchain
// so the tauri build inside the shell script can compile whisper.cpp. A no-op
// on every other platform.
const forwarded = process.argv.slice(2);
const wantsToolchain = forwarded[0] === WIN_TOOLCHAIN_FLAG;
const [script, ...args] = wantsToolchain ? forwarded.slice(1) : forwarded;
if (!script) {
  console.error(
    `usage: run-sh.mjs [${WIN_TOOLCHAIN_FLAG}] <script.sh> [args...]`,
  );
  process.exit(2);
}

const env = { ...process.env };
if (wantsToolchain) applyWinArmToolchain(env, { label: "run-sh" });

const bash = findBash();
const child = spawn(bash, [script, ...args], {
  stdio: "inherit",
  cwd: repoRoot,
  env,
});
child.on("error", (err) => {
  console.error(`run-sh: could not run '${bash} ${script}': ${err.message}`);
  if (process.platform === "win32") {
    console.error(
      "run-sh: install Git for Windows (which ships bash), or set SAVI_BASH " +
        "to a bash.exe",
    );
  }
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
