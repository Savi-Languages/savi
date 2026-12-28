// Local safety checks also work before pnpm install.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  }).trim();

export function checkCaches(cwd, env = process.env) {
  const dirs = ["target", ".test-runtime", "node_modules"];
  for (const name of ["web", "mobile", "desktop", "extension"]) {
    dirs.push("apps/" + name + "/node_modules", "apps/" + name + "/dist");
  }
  for (const name of ["shared", "ui"]) {
    dirs.push("packages/" + name + "/node_modules");
  }
  const local = (p) => {
    if (!realpathSync(p).startsWith(cwd + sep))
      throw Error("Shared writable dependency or build directory: " + p);
  };
  for (const path of dirs) {
    const p = join(cwd, path);
    if (lstatSync(p, { throwIfNoEntry: false })) local(p);
  }
  if (env.CARGO_TARGET_DIR) {
    let p = resolve(cwd, env.CARGO_TARGET_DIR);
    while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
    if (p !== cwd) local(p);
  }
}

export function validate(items, cwd, primary, branch, env) {
  const lease = items.find((item) => {
    const folder = "savi-" + item.task + "-" + item.id;
    const p = item.temporary
      ? join(homedir(), ".codex", "worktrees", folder, "savi")
      : primary;
    return !item.finished && p === cwd;
  });
  const session = env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID;
  if (
    !lease ||
    !branch ||
    branch !== lease.branch ||
    (env.SAVI_LEASE_ID && env.SAVI_LEASE_ID !== lease.id) ||
    (lease.session && session && lease.session !== session)
  ) {
    throw Error(
      "No matching active Savi lease for this branch and path. " +
        "Use workspace.mjs start from the permanent checkout.",
    );
  }
  return lease;
}

export function checkWorkspace(dir = root, env = process.env) {
  const cwd = realpathSync(dir);
  if (!existsSync(join(cwd, ".git"))) {
    checkCaches(cwd, env);
    return null;
  }
  const common = realpathSync(
    git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"),
  );
  const registry = join(common, "savi-workspaces", "leases.json");
  // Fresh CI and independent developer clones have no local registry.
  const lease = existsSync(registry)
    ? validate(
        JSON.parse(readFileSync(registry, "utf8")),
        cwd,
        dirname(common),
        git(cwd, "branch", "--show-current"),
        env,
      )
    : null;
  checkCaches(cwd, env);
  return lease;
}

export function port(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw Error("Invalid service port: " + value);
  }
  return n;
}

export function ports(lease, env) {
  const base = lease?.port;
  const result = {
    web: port(env.SAVI_WEB_PORT ?? (base || 5173)),
    cloud: port(env.SAVI_CLOUD_PORT ?? (base ? base + 1 : 8080)),
    qa: port(env.SAVI_QA_PORT ?? (base ? base + 2 : 5194)),
    desktop: port(env.SAVI_DESKTOP_PORT ?? (base ? base + 3 : 1420)),
    mobile: port(env.SAVI_MOBILE_PORT ?? (base ? base + 4 : 5196)),
    hmr: port(env.SAVI_HMR_PORT ?? (base ? base + 5 : 1421)),
  };
  if (new Set(Object.values(result)).size !== 6)
    throw Error("Each Savi service needs a separate port");
  return result;
}

if (isMain(import.meta.url)) {
  const lease = checkWorkspace();
  const key = process.argv[2];
  if (key) {
    const values = ports(lease, process.env);
    if (!Object.hasOwn(values, key)) throw Error("Unknown service " + key);
    // Playwright forces terminal colors in workers. Keep stdout numeric.
    process.stdout.write(String(values[key]) + "\n");
  }
}
