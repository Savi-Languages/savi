import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../apps/extension/", import.meta.url));
const tool = ".yarn/releases/yarn-3.2.0.cjs";

// Keep the pinned Yarn workspace isolated from the pnpm workspace, even
// on machines without a global yarn executable.
const result = spawnSync(process.execPath, [tool, ...process.argv.slice(2)], {
  cwd,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
