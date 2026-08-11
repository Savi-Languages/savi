#!/usr/bin/env node
// Build the desktop bundle, refusing to build the WRONG one.
//
//   node scripts/build-desktop.mjs host|macos|windows [extra tauri args...]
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

import { spawn } from "node:child_process";

const PLATFORMS = {
  macos: { node: "darwin", label: "macOS", bundles: ".app + .dmg" },
  windows: { node: "win32", label: "Windows", bundles: ".exe (NSIS) + .msi" },
};

const [requested, ...forwarded] = process.argv.slice(2);
if (!requested || (requested !== "host" && !PLATFORMS[requested])) {
  console.error("usage: build-desktop.mjs host|macos|windows [extra tauri args...]");
  process.exit(2);
}

const wanted = PLATFORMS[requested];
if (wanted && process.platform !== wanted.node) {
  const running =
    Object.values(PLATFORMS).find((p) => p.node === process.platform)?.label ??
    process.platform;
  console.error(
    `\n  pnpm build:${requested} builds ${wanted.label} (${wanted.bundles}), and you are on ${running}.\n` +
      `\n  tauri build always targets the machine it runs on, and it cannot\n` +
      `  cross-compile to ${wanted.label}: the bundlers and the whisper.cpp\n` +
      `  toolchain both have to be native. Two ways to get one:\n` +
      `\n    • run this same command on a ${wanted.label} machine` +
      `\n    • merge a PR that bumps the version — CI builds macOS AND Windows\n` +
      `      into a GitHub Release (.github/workflows/release-desktop.yml)\n` +
      `\n  To build for THIS machine instead: pnpm build:desktop\n` +
      `  Details: docs/windows.md\n`,
  );
  process.exit(1);
}

// Same `.cmd`-shim handling as scripts/with-env.mjs: npm-installed CLIs are
// shims on Windows that a bare spawn will not find, and `shell: true` would
// mangle the forwarded args.
const isWindows = process.platform === "win32";
const args = ["--filter", "@savi/desktop", "tauri", "build", ...forwarded];

function run(program, { retryBare }) {
  const child = spawn(program, args, { stdio: "inherit" });
  child.on("error", (err) => {
    if (retryBare && err.code === "ENOENT") {
      run("pnpm", { retryBare: false });
      return;
    }
    console.error(`build-desktop: could not run ${program}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
}

run(isWindows ? "pnpm.cmd" : "pnpm", { retryBare: isWindows });
