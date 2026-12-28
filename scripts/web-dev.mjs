import { checkWorkspace, ports } from "./guard.mjs";
import { spawnTool } from "./spawn-tool.mjs";

const { web, mobile } = ports(checkWorkspace(), process.env);
const args = process.argv.slice(2);
if (args[0] === "--mobile")
  args.splice(
    0,
    1,
    "--host",
    "127.0.0.1",
    "--port",
    String(mobile),
    "--strictPort",
  );
spawnTool("vite", args, {
  env: { ...process.env, SAVI_WEB_PORT: String(web) },
});
