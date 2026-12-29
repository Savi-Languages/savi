import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";
import { spawnTool } from "./spawn-tool.mjs";

const tasks = {
  web: [
    ["--filter", "@savi/web", "build"],
    [
      "--filter",
      "@savi/web",
      "exec",
      "node",
      "--test",
      "qa/offline-shell.test.mjs",
    ],
  ],
  extension: [
    ["extension", "check"],
    ["extension", "build"],
    ["exec", "node", "scripts/extension-manifest.mjs"],
    ["extension", "qa:video-study"],
    ["exec", "node", "scripts/extension-browser.mjs"],
    [
      "--filter",
      "@savi/web",
      "exec",
      "node",
      "--test",
      "--test-concurrency=1",
      "qa/extension-shell.test.mjs",
      "qa/extension-reading.test.mjs",
    ],
  ],
  desktop: [["test:desktop-shell"], ["build:desktop"]],
  android: [["build:android", "--qa"]],
  ios: [["build:ios", "--qa"]],
};

export function plan(targets, platform) {
  if (!targets.length || targets.some((t) => !Object.hasOwn(tasks, t)))
    throw Error("Choose one or more clients: " + Object.keys(tasks).join(", "));
  if (targets.includes("ios") && platform !== "darwin")
    throw Error("iOS requires macOS with Xcode.");
  if (targets.includes("desktop") && !["win32", "darwin"].includes(platform))
    throw Error("Desktop requires Windows or macOS.");
  return [...new Set(targets)].map((client) => ({
    client,
    commands: tasks[client],
  }));
}

function phaseOf(args) {
  if (
    args.includes("--test") ||
    args.includes("qa:video-study") ||
    args.includes("scripts/extension-browser.mjs")
  )
    return "smoke";
  if (args.includes("test:desktop-shell") || args.includes("check"))
    return "tests";
  return "build";
}

export async function checkClients(targets, platform, run) {
  const clients = plan(targets, platform);
  const checks = clients.map(({ client }) => ({
    client,
    build: "unrun",
    smoke: "unrun",
  }));
  if (await run(["version:check"])) return { versionCheck: "failed", checks };
  for (const [index, { commands }] of clients.entries()) {
    const check = checks[index];
    for (const args of commands) {
      const phase = phaseOf(args);
      if (await run(args)) {
        check[phase] = "failed";
        check.failedCommand = ["pnpm", ...args].join(" ");
        break;
      }
      check[phase] =
        check.client === "web" && phase === "smoke"
          ? "offline shell passed"
          : "passed";
    }
  }
  return { versionCheck: "passed", checks };
}

if (isMain(import.meta.url)) {
  const targets = process.argv.slice(2).filter((arg) => arg !== "--");
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const revision = git("rev-parse", "HEAD");
  const dirty = Boolean(git("status", "--porcelain"));
  const result = await checkClients(
    targets,
    process.platform,
    (args) =>
      new Promise((resolve) =>
        spawnTool("pnpm", args, { onExit: resolve, onError: () => resolve(1) }),
      ),
  );
  console.log(
    JSON.stringify(
      {
        revision,
        dirty,
        version: manifest.version,
        host: process.platform,
        arch: process.arch,
        ...result,
      },
      null,
      2,
    ),
  );
  if (
    result.versionCheck !== "passed" ||
    result.checks.some(
      (check) => check.failedCommand || check.build !== "passed",
    )
  )
    process.exitCode = 1;
}
