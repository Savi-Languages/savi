import { checkWorkspace, ports } from "./guard.mjs";
import { spawnTool } from "./spawn-tool.mjs";

const { desktop, hmr } = ports(checkWorkspace(), process.env);
const build = { devUrl: "http://localhost:" + desktop };
spawnTool(
  "pnpm",
  [
    "--filter",
    "@savi/desktop",
    "tauri",
    "dev",
    "--config",
    JSON.stringify({ build }),
    ...process.argv.slice(2),
  ],
  {
    env: {
      ...process.env,
      SAVI_DESKTOP_PORT: String(desktop),
      SAVI_HMR_PORT: String(hmr),
    },
  },
);
