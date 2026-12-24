#!/usr/bin/env node
// Run a command with extra environment variables, on any OS.
//
//   node scripts/with-env.mjs KEY=VALUE [KEY=VALUE...] -- <command> [args...]
//
// `KEY=value cmd` is shell syntax POSIX shells understand and Windows'
// cmd.exe does not — and cmd.exe is what pnpm runs package.json scripts
// through on Windows. So the dev scripts that need one env var stopped
// working there with a "'VITE_SAVI_API_URL' is not recognized" that says
// nothing about the actual problem. This is the portable spelling; it stays a
// hand-written 30 lines rather than a `cross-env` dependency because that is
// all it needs to be.

import { spawnTool } from "./spawn-tool.mjs";
import {
  WIN_TOOLCHAIN_FLAG,
  applyWinArmToolchain,
} from "./win-arm-toolchain.mjs";

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
if (split === -1 || split === argv.length - 1) {
  console.error(
    "usage: with-env.mjs KEY=VALUE [KEY=VALUE...] -- <command> [args...]",
  );
  process.exit(2);
}

const env = { ...process.env };

// `--win-toolchain` asks for the Windows-on-Arm C toolchain to be filled in
// (a no-op everywhere else). It goes first, before the KEY=VALUE pairs, so an
// explicit pair on the command line still has the last word.
const assignments = argv
  .slice(0, split)
  .filter((arg) => arg !== WIN_TOOLCHAIN_FLAG);
if (argv.slice(0, split).includes(WIN_TOOLCHAIN_FLAG)) {
  applyWinArmToolchain(env, { label: "with-env" });
}

for (const assignment of assignments) {
  const eq = assignment.indexOf("=");
  if (eq <= 0) {
    console.error(`with-env: '${assignment}' is not KEY=VALUE`);
    process.exit(2);
  }
  env[assignment.slice(0, eq)] = assignment.slice(eq + 1);
}

const [command, ...args] = argv.slice(split + 1);

// Finding the Windows `.cmd` shim, and running it without cmd.exe eating the
// quoting, is fiddly enough to live in one place — see spawn-tool.mjs.
spawnTool(command, args, { env });
