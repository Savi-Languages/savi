import { spawn, spawnSync } from "node:child_process";

// The first dictionary build can take minutes. Finish it before Vite accepts
// lookups, whose shorter timeout allows recovery from a stalled worker.
const build = spawnSync(
  "cargo",
  [
    "build",
    "--locked",
    "-p",
    "savi-cloud",
    "--example",
    "reading-study-preview",
  ],
  { cwd: new URL("../../../", import.meta.url), stdio: "inherit" },
);
if (build.error) console.error(build.error.message);
if (build.status !== 0) process.exit(build.status ?? 1);

const child = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "127.0.0.1",
    "--port",
    "5297",
    "--strictPort",
    ...process.argv.slice(2),
  ],
  {
    stdio: "inherit",
    env: { ...process.env, SAVI_READING_DICTIONARY: "1" },
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
