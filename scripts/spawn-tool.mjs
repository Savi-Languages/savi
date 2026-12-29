#!/usr/bin/env node
// Spawn a PATH tool (`pnpm`, `cargo`, ...) the same way on every OS.
//
// Two Windows facts collide here, and each one alone has a tidy answer that
// the other rules out:
//
//   * pnpm and friends are `.cmd` shims on Windows, so a bare `spawn("pnpm")`
//     finds nothing. Naming `pnpm.cmd` fixes that.
//   * Since the CVE-2024-27980 mitigation (Node 18.20.2 / 20.12 / 21.7 and
//     up), `spawn` REFUSES a `.cmd` or `.bat` unless `shell: true`, and it
//     refuses by throwing EINVAL *synchronously* — so a `child.on("error")`
//     fallback never runs. That is what upgrading this repo's Node to 24
//     turned into `Error: spawn EINVAL` out of `dev:prod:*`.
//
// So the shim has to be run through a shell, and `shell: true` is exactly the
// thing the old comment here warned about: it concatenates argv into one
// string and lets cmd.exe re-split it, mangling anything quoted. The answer is
// to quote the arguments ourselves, on the way in, using the rules cmd.exe
// actually applies — which is what `quoteForCmd` below is.
//
// Everywhere that is not Windows, this is a plain `spawn` and none of the
// above happens.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
// win32 semantics explicitly: `resolveTool` walks a WINDOWS PATH whenever its
// `platform` argument says so, and the host's own separator would be ":" when
// the tests run on macOS — see the same note in win-arm-toolchain.mjs.
import { win32 as winPath } from "node:path";
const { delimiter, join } = winPath;

/**
 * Quote one argument so cmd.exe hands it back to the child unchanged.
 *
 * Backslashes are only special immediately before a quote, so runs of them
 * are doubled there (and at the end, where the closing quote makes them
 * adjacent to one) and left alone everywhere else.
 */
export function quoteForCmd(arg) {
  if (arg === "") return '""';
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  return `"${escaped}"`;
}

/** Windows shims that `spawn` will not start without a shell. */
export function needsShell(program, platform = process.platform) {
  return platform === "win32" && /\.(cmd|bat)$/i.test(program);
}

/**
 * What `command` actually is on this machine.
 *
 * Resolved up front rather than by trying and falling back, because the shell
 * needed for a `.cmd` swallows the "not found" that a fallback would key on:
 * cmd.exe reports it as ordinary output and exit 1, not as ENOENT. A real
 * `.exe` is preferred over a shim precisely because it needs no shell at all.
 */
export function resolveTool(
  command,
  { platform = process.platform, env = process.env } = {},
) {
  if (platform !== "win32" || /[.\\/]/.test(command)) return command;
  const entries = (
    Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? ""
  )
    .split(delimiter)
    .filter(Boolean);
  for (const extension of [".exe", ".cmd", ".bat"]) {
    for (const entry of entries) {
      const candidate = join(
        entry.replace(/^"|"$/g, ""),
        `${command}${extension}`,
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  return command;
}

/** Run `command` with `args`, forwarding stdio and the child's exit code. */
export function spawnTool(command, args, { env, onExit, onError } = {}) {
  const program = resolveTool(command, { env: env ?? process.env });
  const useShell = needsShell(program);
  const child = spawn(program, useShell ? args.map(quoteForCmd) : args, {
    stdio: "inherit",
    env,
    shell: useShell,
    // We did the quoting; stop the shell layer from doing it again.
    windowsVerbatimArguments: useShell,
  });
  child.on("error", (err) => {
    console.error(`could not run ${program}: ${err.message}`);
    if (onError) onError(err);
    else process.exit(1);
  });
  // Forward the child's fate, signals included: Ctrl-C should end the dev
  // server, not orphan it.
  child.on("exit", (code, signal) =>
    (onExit ?? ((c) => process.exit(c)))(signal ? 1 : (code ?? 0)),
  );
}
