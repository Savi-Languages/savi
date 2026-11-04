#!/usr/bin/env node
// Run an app against the throwaway dev cloud on Cloud Run:
//
//   pnpm dev:remote:web --db [--no-sw]
//   pnpm dev:remote:desktop --db
//
// The dev cloud sits in Singapore beside the database, so it factors the
// trans-Pacific link out of a dev session. It runs against the REAL Supabase
// Postgres, which is why `--db` is mandatory: the flag is you saying so.
//
// Before the app starts, this compares what the dev cloud reports at /v2/info
// with this checkout, and rebuilds + redeploys only if the CLOUD differs. A
// commit that touched just the UI needs no four-minute rebuild, so /v2/info can
// legitimately show an older commit than HEAD. Uncommitted cloud edits count:
// they deploy as `<sha>-dirty-<hash>`, where the hash covers their content, so
// a second edit is told apart from the first.
//
// This must only ever touch the dev cloud. Every gcloud call names its project
// and region outright (never the active gcloud config), is built from
// DEV_CLOUD below, and passes `assertDevOnly` on its way out. Images go to
// their own `savi-cloud-dev` repository path, away from production's images.
// Needs a logged-in gcloud CLI, but only when a deploy is actually due.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "./is-main.mjs";
import { needsShell, quoteForCmd, resolveTool } from "./spawn-tool.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const DEV_CLOUD = Object.freeze({
  project: "savi-languages-prod",
  region: "asia-southeast1",
  service: "savi-cloud-dev",
  // Holds no roles: the cloud uses no Google identity, and the default compute
  // account it would otherwise run as has Editor on the whole project.
  runtimeAccount:
    "savi-cloud-dev-runtime@savi-languages-prod.iam.gserviceaccount.com",
  url: "https://savi-cloud-dev-503292349846.asia-southeast1.run.app",
  image:
    "asia-southeast1-docker.pkg.dev/savi-languages-prod/savi/savi-cloud-dev",
});

/**
 * Everything that can change the cloud binary. The Dockerfile copies the whole
 * repo, but compiles only savi-cloud + savi-core against the workspace
 * manifests, so nothing else changes what runs.
 */
export const CLOUD_PATHS = Object.freeze([
  "crates/savi-cloud",
  "crates/savi-core",
  "Cargo.toml",
  "Cargo.lock",
  "cloudbuild.yaml",
]);

const USAGE =
  "usage: pnpm dev:remote:web|dev:remote:desktop --db [--no-sw]\n" +
  "  --db is required: the dev cloud uses the REAL database (writes are " +
  "LIVE).\n" +
  "  For the deployed production cloud, use pnpm dev:prod:*.\n" +
  "  For a cloud on this machine, use pnpm dev:local:*.";

/** The app to run and the flags for dev-local.sh; throws on a bad command. */
export function parseArgs(argv) {
  let app = "";
  let db = false;
  const forward = [];
  for (const arg of argv) {
    if (arg === "web" || arg === "desktop") app = arg;
    else if (arg === "--db") db = true;
    else if (arg === "--sw" || arg === "--no-sw") forward.push(arg);
    else throw new Error(`unknown argument '${arg}'\n${USAGE}`);
  }
  if (!app) throw new Error(`no app given\n${USAGE}`);
  if (!db) throw new Error(`--db is required\n${USAGE}`);
  return { app, forward };
}

function git(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new Error(`could not run git: ${result.error}`);
  return { status: result.status, stdout: result.stdout };
}

function gitText(args, cwd) {
  const { status, stdout } = git(args, cwd);
  if (status !== 0) throw new Error(`git ${args[0]} exited ${status}`);
  return stdout.toString("utf8").trim();
}

/** A fingerprint of uncommitted cloud edits, or null when there are none. */
function dirtyHash(cwd) {
  const paths = ["--", ...CLOUD_PATHS];
  const diff = git(["diff", "--binary", "HEAD", ...paths], cwd);
  if (diff.status !== 0) throw new Error(`git diff exited ${diff.status}`);
  const untracked = gitText(
    ["ls-files", "--others", "--exclude-standard", "-z", ...paths],
    cwd,
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  if (diff.stdout.length === 0 && untracked.length === 0) return null;
  const hash = createHash("sha256").update(diff.stdout);
  for (const file of untracked) {
    hash.update(`\0${file}\0`).update(readFileSync(join(cwd, file)));
  }
  return hash.digest("hex").slice(0, 12);
}

/** What a build of this checkout would be, and the stamp it would report. */
export function localBuild(cwd) {
  const sha = gitText(["rev-parse", "HEAD"], cwd);
  const dirty = dirtyHash(cwd);
  return { sha, dirty, stamp: dirty ? `${sha}-dirty-${dirty}` : sha };
}

/** Splits a /v2/info stamp; null for anything this script did not deploy. */
export function parseStamp(stamp) {
  const match = /^([0-9a-f]{7,40})(?:-dirty-([0-9a-f]+))?$/.exec(stamp);
  return match ? { sha: match[1], dirty: match[2] ?? null } : null;
}

/** Why the dev cloud needs a redeploy, or null when it already matches. */
export function deployReason(deployed, local, cwd) {
  if (!deployed) return "the dev cloud did not report a build";
  const parsed = parseStamp(deployed);
  if (!parsed) return `the dev cloud reports an unknown build (${deployed})`;
  if (parsed.dirty !== local.dirty) {
    return `uncommitted cloud code differs (deployed ${deployed})`;
  }
  if (parsed.sha === local.sha) return null;
  const diff = git(
    ["diff", "--quiet", parsed.sha, local.sha, "--", ...CLOUD_PATHS],
    cwd,
  );
  if (diff.status === 0) return null;
  if (diff.status === 1) {
    return `cloud code changed since the deployed ${parsed.sha.slice(0, 12)}`;
  }
  // Rebased away, or only ever on another machine: nothing to compare with.
  return `the deployed commit ${parsed.sha.slice(0, 12)} is not in this repo`;
}

/**
 * The deploy's env file, from crates/savi-cloud/.env. PORT is left out because
 * Cloud Run reserves it. Values are JSON-quoted, which YAML reads as strings.
 */
export function envFileToYaml(text) {
  const vars = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const eq = line.indexOf("=");
    if (!line || line.startsWith("#") || eq <= 0) continue;
    const key = line
      .slice(0, eq)
      .replace(/^export\s+/, "")
      .trim();
    let value = line.slice(eq + 1).trim();
    const quoted = /^(["'])(.*?)\1/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, "");
    if (key !== "PORT") vars.set(key, value);
  }
  if (!vars.get("DATABASE_URL")) {
    throw new Error(
      "crates/savi-cloud/.env has no DATABASE_URL, so the dev cloud would " +
        "not reach the database",
    );
  }
  return [...vars].map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join("");
}

export function buildArgs(stamp) {
  return [
    "builds",
    "submit",
    ".",
    "--config",
    "cloudbuild.yaml",
    "--substitutions",
    `_IMAGE=${DEV_CLOUD.image}:${stamp},_GIT_SHA=${stamp}`,
    "--project",
    DEV_CLOUD.project,
    "--quiet",
  ];
}

export function deployArgs(stamp, envFile) {
  return [
    "run",
    "deploy",
    DEV_CLOUD.service,
    "--image",
    `${DEV_CLOUD.image}:${stamp}`,
    "--service-account",
    DEV_CLOUD.runtimeAccount,
    "--region",
    DEV_CLOUD.region,
    "--env-vars-file",
    envFile,
    "--max-instances",
    "1",
    "--min-instances",
    "0",
    "--cpu",
    "1",
    "--memory",
    "1Gi",
    "--cpu-boost",
    "--allow-unauthenticated",
    "--project",
    DEV_CLOUD.project,
    "--quiet",
  ];
}

/** The last line of defence: nothing but the dev cloud reaches gcloud. */
export function assertDevOnly(args) {
  const named = args.join(" ");
  const allowed =
    (args[0] === "builds" && args[1] === "submit") ||
    (args[0] === "run" &&
      args[1] === "deploy" &&
      args[2] === DEV_CLOUD.service &&
      args[args.indexOf("--region") + 1] === DEV_CLOUD.region &&
      args[args.indexOf("--service-account") + 1] === DEV_CLOUD.runtimeAccount);
  if (!allowed || /savi-cloud(?!-dev)/.test(named)) {
    throw new Error(`refusing a gcloud call beyond the dev cloud: ${named}`);
  }
}

/** Run gcloud with output shown; rejects if it is missing or fails. */
function runGcloud(args, cwd) {
  assertDevOnly(args);
  const program = resolveTool("gcloud");
  const useShell = needsShell(program);
  // cmd.exe also splits on `,` `;` `=`; --substitutions has all but one.
  const quote = (arg) =>
    /[,;=]/.test(arg) && !/[\s"]/.test(arg) ? `"${arg}"` : quoteForCmd(arg);
  const child = spawn(program, useShell ? args.map(quote) : args, {
    cwd,
    stdio: "inherit",
    shell: useShell,
    windowsVerbatimArguments: useShell,
  });
  const hint = "Is the gcloud CLI installed and logged in? (gcloud auth login)";
  return new Promise((done, fail) => {
    child.on("error", (err) =>
      fail(new Error(`could not run gcloud: ${err.message}. ${hint}`)),
    );
    child.on("exit", (code, signal) => {
      if (code === 0) done();
      else {
        const how = signal ? `was killed by ${signal}` : `exited ${code}`;
        fail(new Error(`gcloud ${args[0]} ${args[1]} ${how}. ${hint}`));
      }
    });
  });
}

/** The build the dev cloud reports, or null if it cannot say. */
async function fetchDeployedStamp() {
  try {
    // Generous: the service scales to zero, so this may be a cold start.
    const response = await fetch(`${DEV_CLOUD.url}/v2/info`, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return null;
    const { gitSha } = await response.json();
    return typeof gitSha === "string" ? gitSha : null;
  } catch {
    return null;
  }
}

/** Leaves the dev cloud serving this checkout's cloud code. */
export async function ensureDevCloud({
  cwd = repoRoot,
  fetchStamp = fetchDeployedStamp,
  gcloud = runGcloud,
  log = (line) => console.log(`[dev-remote] ${line}`),
} = {}) {
  const local = localBuild(cwd);
  const deployed = await fetchStamp();
  const reason = deployReason(deployed, local, cwd);
  if (!reason) {
    log(`dev cloud is current (${deployed})`);
    return;
  }
  log(`redeploying ${DEV_CLOUD.service}: ${reason}`);

  // Read before the build, so a missing file fails in a second, not minutes.
  const envPath = join(cwd, "crates/savi-cloud/.env");
  if (!existsSync(envPath)) {
    throw new Error(
      "--db needs crates/savi-cloud/.env (DATABASE_URL, SUPABASE_JWKS_URL)",
    );
  }
  const yaml = envFileToYaml(readFileSync(envPath, "utf8"));

  await gcloud(buildArgs(local.stamp), cwd);

  // The file holds credentials, so it lives only as long as the deploy.
  const dir = mkdtempSync(join(tmpdir(), "savi-dev-env-"));
  const envFile = join(dir, "env.yaml");
  try {
    writeFileSync(envFile, yaml, { mode: 0o600 });
    await gcloud(deployArgs(local.stamp, envFile), cwd);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const now = await fetchStamp();
  if (now !== local.stamp) {
    throw new Error(
      `deployed ${local.stamp}, but the dev cloud reports ${now ?? "nothing"}`,
    );
  }
  log(`dev cloud is now ${now}`);
}

/** Hands over to dev-local.sh, which starts the app as dev:local:* does. */
function startApp({ app, forward }) {
  const toolchain = app === "desktop" ? ["--win-toolchain"] : [];
  const child = spawn(
    process.execPath,
    [
      "scripts/run-sh.mjs",
      ...toolchain,
      "scripts/dev-local.sh",
      app,
      "--db",
      `--cloud-url=${DEV_CLOUD.url}`,
      ...forward,
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
  child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
}

async function main() {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    await ensureDevCloud();
    startApp(parsed);
  } catch (err) {
    console.error(`[dev-remote] ${err.message}`);
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main();
