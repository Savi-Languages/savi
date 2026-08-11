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

import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
if (split === -1 || split === argv.length - 1) {
  console.error("usage: with-env.mjs KEY=VALUE [KEY=VALUE...] -- <command> [args...]");
  process.exit(2);
}

const env = { ...process.env };
for (const assignment of argv.slice(0, split)) {
  const eq = assignment.indexOf("=");
  if (eq <= 0) {
    console.error(`with-env: '${assignment}' is not KEY=VALUE`);
    process.exit(2);
  }
  env[assignment.slice(0, eq)] = assignment.slice(eq + 1);
}

const [command, ...args] = argv.slice(split + 1);

// Deliberately NOT `shell: true`. A shell would resolve `pnpm` to `pnpm.cmd`
// on Windows for us, but it also concatenates argv into one string and
// re-splits it, so anything quoted arrives mangled. Naming the `.cmd` shim
// directly keeps argv intact; if that guess is wrong (a real executable like
// `node`), the ENOENT retry below uses the bare name.
const isWindows = process.platform === "win32";
const shim = isWindows && !/[.\\/]/.test(command) ? `${command}.cmd` : null;

function run(program, { retryBare }) {
  const child = spawn(program, args, { stdio: "inherit", env });
  child.on("error", (err) => {
    if (retryBare && err.code === "ENOENT") {
      run(command, { retryBare: false });
      return;
    }
    console.error(`with-env: could not run ${program}: ${err.message}`);
    process.exit(1);
  });
  // Forward the child's fate, signals included: Ctrl-C should end the dev
  // server, not orphan it.
  child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
}

run(shim ?? command, { retryBare: shim !== null });
