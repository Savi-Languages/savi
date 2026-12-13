#!/usr/bin/env node
// Serialize allocation and retirement across Claude, Codex and shells.
// A lease is released by its owner, never by a timeout.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync,
  readdirSync, renameSync, rmdirSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const run = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
const common = realpathSync(
  run(here, "rev-parse", "--path-format=absolute", "--git-common-dir"),
);
const primary = dirname(common);
const directory = join(common, "savi-workspaces");
const registry = join(directory, "leases.json");
const mutex = join(directory, "updating");
const retention = 7 * 24 * 60 * 60 * 1000;
const worktrees = join(homedir(), ".codex", "worktrees");
const output = (value) => console.log(JSON.stringify(value, null, 2));

function validateName(task) {
  requireThat(/^[a-z][a-z0-9-]{0,39}$/.test(task),
    "Choose a lowercase task name (letters, digits and hyphens).");
}
function folder(item) {
  validateName(item.task);
  requireThat(/^[a-f0-9]{12}$/.test(item.id), "Bad workspace ID");
  return join(worktrees, "savi-" + item.task + "-" + item.id, "savi");
}
function workdir(item) {
  return item.temporary ? folder(item) : primary;
}

function locked(action) {
  mkdirSync(directory, { recursive: true });
  const until = Date.now() + 30000;
  for (;;) {
    try {
      mkdirSync(mutex);
      break;
    } catch (e) {
      if (e.code !== "EEXIST" || Date.now() > until) {
        throw new Error("Registry busy or unavailable. Inspect " + mutex);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
    }
  }
  try {
    const items = existsSync(registry)
      ? JSON.parse(readFileSync(registry, "utf8"))
      : [];
    const save = () => {
      const tmp = registry + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify(items, null, 2), { flag: "wx" });
      renameSync(tmp, registry);
    };
    action(items, save);
  } finally {
    rmdirSync(mutex);
  }
}

const head = (p) => run(p, "rev-parse", "HEAD");
const branch = (p) => run(p, "branch", "--show-current");
const edits = (p) =>
  run(p, "status", "--porcelain=v1", "-uall", "--ignore-submodules=none");
function pending(p) {
  const admin = run(p, "rev-parse", "--absolute-git-dir");
  return [
    "index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "rebase-apply",
    "rebase-merge", "BISECT_START", "REVERT_HEAD", "sequencer",
  ].some((name) => existsSync(join(admin, name)));
}

function start(items, save, args) {
  const task = args.shift() ?? "";
  validateName(task);
  const parallel = args[0] === "--parallel";
  if (parallel) args.shift();
  const base = args[0] === "--base" && args.length === 2 ? args[1] : "";
  requireThat(!args.length || base, "start TASK [--parallel] [--base REF]");
  const id = randomUUID().replaceAll("-", "").slice(0, 12);
  const busy = items.some((item) => !item.temporary);
  const current = branch(primary);
  const isolate = Boolean(parallel || base || busy || !current ||
    ["main", "master"].includes(current) || pending(primary) ||
    edits(primary));
  const ref = base || "HEAD";
  const parent = run(primary, "rev-parse", "--verify",
    "--end-of-options", ref + "^{commit}");
  const item = {
    id, task, parent, started: Date.now(), temporary: isolate,
    branch: isolate ? "work/" + task + "-" + id : current,
  };
  if (isolate) {
    const dir = folder(item);
    mkdirSync(worktrees, { recursive: true });
    mkdirSync(dirname(dir));
    run(primary, "worktree", "add", "-b", item.branch, dir, parent);
  }
  items.push(item);
  save();
  output({ ...item, path: workdir(item),
    note: isolate ? "Use only this folder. Base is a committed snapshot."
      : "You hold the primary checkout until finish." });
}

function finish(items, save, args) {
  const [id, flag] = args;
  requireThat(args.length === 1 ||
    (args.length === 2 && flag === "--park"), "finish ID [--park]");
  const index = items.findIndex((item) => item.id === id);
  const item = items[index];
  requireThat(item && !item.finished, "Unknown or released lease");
  const p = workdir(item);
  requireThat(branch(p) === item.branch && !pending(p),
    "Branch changed or Git operation pending. Lease retained.");
  const dirty = Boolean(edits(p));
  if (item.temporary) {
    requireThat(!dirty, "Commit or preserve outstanding files first.");
    item.tip = head(p);
    item.park = flag === "--park";
    item.finished = Date.now();
    run(primary, "update-ref", "refs/savi/finished/" + id, item.tip);
  } else {
    items.splice(index, 1);
  }
  save();
  output({ released: id, dirty, path: p });
}

function registered() {
  return run(primary, "worktree", "list", "--porcelain", "-z")
    .split("\0\0").filter(Boolean).map((record) => {
      const [line, ...details] = record.split("\0");
      return { path: resolve(line.slice(9)), details };
    });
}

function cacheDirs(p) {
  // Preserve even generated dependencies outside the retiring worktree.
  return ["node_modules", "target", "apps/mobile/node_modules",
    "apps/desktop/node_modules", "apps/web/node_modules",
    "packages/ui/node_modules", "packages/shared/node_modules"]
    .filter((key) => existsSync(join(p, key)));
}
function eligible(item, trees) {
  if (!item.temporary || !item.finished) return "active";
  if (!(Date.now() - item.finished >= retention)) return "grace period";
  const p = folder(item);
  const entry = trees.find((tree) => tree.path === p);
  if (!entry || !existsSync(p)) return "missing or moved";
  if (entry.details.some((s) => /^(locked|prunable)/.test(s))) {
    return "locked or unavailable";
  }
  const matches = realpathSync(p) === p &&
    realpathSync(run(p, "rev-parse", "--path-format=absolute",
      "--git-common-dir")) === common;
  if (!matches || pending(p)) return "path or Git state changed";
  if (item.branch !== "work/" + item.task + "-" + item.id ||
      branch(p) !== item.branch || head(p) !== item.tip ||
      run(primary, "rev-parse", "refs/savi/finished/" + item.id)
        !== item.tip) return "branch or saved commit changed";
  if (!item.park &&
      run(primary, "rev-list", "--max-count=1", item.tip,
        "--not", "HEAD")) return "pending integration";
  if (edits(p)) return "outstanding files";
  if (run(p, "ls-files", "-v", "-z").split("\0")
      .some((row) => /^[a-zS] /.test(row))) return "hidden index flags";
  const caches = cacheDirs(p);
  for (const key of caches) {
    const d = join(p, key);
    if (!lstatSync(d).isDirectory() || realpathSync(d) !== d ||
        run(p, "ls-files", "--", key)) return "unusual cache path";
  }
  const rest = run(p, "status", "--porcelain=v1", "-uall",
    "--ignored=matching", "-z").split("\0").some((row) =>
    row && !caches.some((key) => row.startsWith("!! " + key + "/")));
  return rest ? "local or ignored files" : null;
}

function retire(item) {
  const p = folder(item);
  const cache = join(directory, "saved-builds", item.id);
  const moved = [];
  try {
    for (const key of cacheDirs(p)) {
      const from = join(p, key);
      const to = join(cache, key);
      requireThat(!existsSync(to), "Cache already preserved");
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
      moved.push([from, to]);
    }
    requireThat(!run(p, "status", "--porcelain=v1", "-uall",
      "--ignored=matching") && head(p) === item.tip &&
      branch(p) === item.branch && !pending(p),
      "Files changed during retirement");
    run(primary, "worktree", "remove", p);
  } catch (e) {
    for (const [from, to] of moved.reverse()) {
      if (existsSync(p) && !existsSync(from)) renameSync(to, from);
    }
    throw e;
  }
  // Remove the empty per-job container only.
  try { rmdirSync(dirname(p)); } catch { /* Keep unrelated files. */ }
  return moved.length ? cache : null;
}

function audit(trees) {
  const seen = new Set(trees.map((tree) => tree.path));
  const extra = [];
  const skipped = [];
  function visit(p, depth) {
    if (seen.has(p) || !existsSync(p) || !depth) return;
    seen.add(p);
    try {
      if (existsSync(join(p, ".git"))) {
        const url = run(p, "config", "--get", "remote.origin.url");
        if (/[/:]savi-languages\/savi(?:\.git)?\/?$/i.test(url)) {
          extra.push(p);
        }
        return;
      }
      for (const item of readdirSync(p, { withFileTypes: true })) {
        if (!item.isDirectory() || item.isSymbolicLink() ||
            ["node_modules", "target", ".git"].includes(item.name)) {
          continue;
        }
        visit(join(p, item.name), depth - 1);
      }
    } catch {
      skipped.push(p);
    }
  }
  visit(worktrees, 4);
  visit(join(homedir(), "source"), 4);
  visit(join(homedir(), "Documents", "Codex"), 6);
  return { extra, skipped };
}

function inspect(items, save, apply) {
  const trees = registered();
  const reports = [];
  for (const item of [...items]) {
    const path = workdir(item);
    const report = { ...item, path };
    try {
      const reason = eligible(item, trees);
      report.state = reason || "eligible";
      if (!reason && apply) {
        report.savedBuilds = retire(item);
        items.splice(items.indexOf(item), 1);
        save();
        report.state = "retired";
      }
    } catch (e) {
      report.state = "blocked";
      report.error = e.message;
      process.exitCode = 1;
    }
    reports.push(report);
  }
  const unmanaged = trees.map((t) => t.path)
    .filter((p) => p !== primary && !reports.some((v) => v.path === p));
  output({ primary, branch: branch(primary), unmanaged, reports,
    ...(op === "audit" ? audit(trees) : {}) });
}

// Keep a private local checkpoint without changing any index or branch.
// Ignored files (including credentials) stay in their original folders.
function backup() {
  const dest = join(homedir(), "Savi-Recovery", randomUUID());
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  const bundle = join(dest, "repository.bundle");
  run(primary, "bundle", "create", bundle, "--all");
  run(primary, "bundle", "verify", bundle);
  const rows = registered();
  for (const [i, row] of rows.entries()) {
    const p = row.path;
    requireThat(!pending(p), "Pending Git operation in " + p);
    const dir = join(dest, String(i));
    mkdirSync(dir);
    for (const [file, flags] of [
      ["index.patch", ["--cached"]], ["files.patch", []],
    ]) {
      run(p, "diff", "--binary", "--no-ext-diff", "--no-textconv",
        "--output=" + join(dir, file), ...flags);
    }
    const untracked = run(p, "ls-files", "--others",
      "--exclude-standard", "-z").split("\0").filter(Boolean);
    for (const name of untracked) {
      const target = join(dir, "untracked", name);
      requireThat(lstatSync(join(p, name)).isFile(),
        "Back up non-regular file separately in " + p);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(p, name), target);
    }
  }
  writeFileSync(join(dest, "worktrees.json"), JSON.stringify(rows, null, 2));
  output({ dest, worktrees: rows.length, excludes: "ignored files" });
}

const [op = "status", ...args] = process.argv.slice(2);
try {
  requireThat(realpathSync(join(primary, ".git")) === common,
    "Run from the main Savi repository or a registered worktree");
  locked((items, save) => {
    if (op === "start") return start(items, save, args);
    if (op === "finish") return finish(items, save, args);
    if (op === "backup") return backup();
    if (["status", "audit", "cleanup"].includes(op)) {
      const apply = op === "cleanup" && args[0] === "--apply";
      requireThat(args.length === Number(apply), "Unexpected arguments");
      return inspect(items, save, apply);
    }
    throw new Error("Expected start, finish, status, audit or cleanup");
  });
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
