import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { needsShell, quoteForCmd, resolveTool } from "./spawn-tool.mjs";
import { isMain } from "./is-main.mjs";
import { checkWorkspace } from "./guard.mjs";
import { audit, changes, git } from "./checks/changes.mjs";
import { checkHistory, reviewStructure } from "./checks/structure-review.mjs";
import { scanPlatform } from "./checks/platform.mjs";

const privacy = [
  "analyticsPrivacy",
  "captureConsent",
  "saviError",
  "audioSyncSettings",
  "transcriptSyncSettings",
];

export function affected(paths) {
  const any = (pattern) => paths.some((p) => pattern.test(p));
  const tools = any(
    /^(scripts\/|\.github\/workflows\/preflight|package\.json|pnpm-)/,
  );
  const ui = tools || any(/^(apps|packages)\//);
  const rust = tools || any(/^(crates\/|Cargo\.|apps\/desktop\/src-tauri)/);
  return { ui, rust, privacy: ui || rust };
}

function run(cmd, ...args) {
  console.log("+", cmd, ...args);
  const program = resolveTool(cmd, { env: process.env });
  const shell = needsShell(program);
  const result = spawnSync(program, shell ? args.map(quoteForCmd) : args, {
    stdio: "inherit",
    windowsHide: true,
    windowsVerbatimArguments: shell,
    shell,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(cmd + " failed");
}

function native() {
  const cargo = (name, ...args) => {
    const result = spawnSync(
      "cargo",
      ["test", "--locked", "-p", "savi-" + name, ...args],
      {
        stdio: ["ignore", "pipe", "inherit"],
        encoding: "utf8",
        windowsHide: true,
      },
    );
    if (result.error) throw result.error;
    process.stdout.write(result.stdout);
    if (result.status !== 0 || !/test result: ok\. [1-9]/.test(result.stdout))
      throw Error(name + ": native contract suite failed or empty");
  };
  cargo("core", "--test", "wire");
  cargo("daemon", "--lib", "offline_outbox");
  cargo("daemon", "--lib", "ambient_outbox");
  cargo("cloud", "--test", "api", "replayed_ids");
  cargo("cloud", "--test", "chat", "disclosure");
  cargo("cloud", "--test", "chat", "consent_version");
}

function check({ errors, notices }) {
  notices.forEach((message) => console.warn(message));
  if (errors.length) throw Error(errors.join("\n"));
}

function auditBranch(ci) {
  const base = ci ? process.env.SAVI_VERIFY_BASE : localBase();
  if (!base) throw Error("Missing pull request base");
  const head = ci ? process.env.SAVI_VERIFY_HEAD : "HEAD";
  if (!head) throw Error("Missing pull request head");
  // Integration branches can carry years of equivalent, rebased history.
  // Audit the whole diff, and individual commits since this check shipped.
  const introduction = git(
    "log",
    "-1",
    "--diff-filter=A",
    "--format=%H",
    head,
    "--",
    "scripts/verify.mjs",
  );
  const commits = introduction
    ? git("rev-list", "--no-merges", head, "^" + base, "^" + introduction)
        .split("\n")
        .filter(Boolean)
    : [];
  const change = changes(base, ci ? "HEAD" : undefined);
  for (const sha of commits) {
    try {
      // Enforce each commit. Report readability once for the resulting diff.
      const snapshot = changes(sha + "^", sha);
      check(audit(snapshot, false, false));
      checkHistory(snapshot, change);
    } catch (error) {
      throw Error(sha.slice(0, 10) + ": " + error.message);
    }
  }
  check(audit(change));
  return { count: commits.length, paths: [...change.changed.keys()] };
}

function privacyTests() {
  const files = privacy.map((name) => "src/lib/" + name + ".test.ts");
  for (const file of files)
    if (!existsSync("packages/ui/" + file)) throw Error("Missing " + file);
  const vitest = (pkg, ...args) =>
    run(
      "pnpm",
      "--filter",
      "@savi/" + pkg,
      "exec",
      "vitest",
      "run",
      "--maxWorkers=1",
      "--minWorkers=1",
      ...args,
    );
  vitest("ui", ...files);
  vitest("desktop", "src/shellSync.test.ts", "src/driveSync.test.ts");
  vitest("mobile", "src/nativeCapture.test.ts", "src/heardSync.test.ts");
}

function verify(ci) {
  const { count, paths } = auditBranch(ci);
  const scope = affected(paths);
  const errors = scanPlatform();
  if (errors.length) throw Error(errors.join("\n"));
  if (!ci) {
    for (const task of [
      "version:check",
      "lint:eol",
      "lint:architecture",
      "lint:ui",
      "test:scripts",
      "typecheck",
    ])
      run("pnpm", task);
  }
  if (scope.privacy) privacyTests();
  if (!ci && scope.rust) native();
  if (!ci && scope.ui) {
    run("pnpm", "--filter", "@savi/ui", "exec", "vitest", "run", "src/coast");
    process.env.SAVI_REQUIRED_VISUAL = "1";
    run("pnpm", "test:visual", "--project=small-phone", "--project=desktop");
  }
  console.log("Verified", count, "commits and", paths.length, "changed paths");
}

function main(mode) {
  checkWorkspace();
  if (mode === "--staged") {
    check(audit(changes("HEAD", "--cached"), true));
    run("git", "diff", "--cached", "--check");
    return;
  }
  if (mode === "--native") return native();
  if (mode === "--structure")
    return check(reviewStructure(changes(localBase())));
  if (mode && mode !== "--ci")
    throw Error("Use verify [--staged|--ci|--native|--structure]");
  verify(mode === "--ci");
}

function localBase() {
  for (const ref of ["origin/main", "main", "HEAD^"]) {
    try {
      return git("merge-base", "HEAD", ref);
    } catch {
      /* A fresh clone can have only HEAD. */
    }
  }
  return "HEAD";
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
