#!/usr/bin/env node
// Serialize allocation and retirement across Claude, Codex and shells.
// A lease is released by its owner, never by a timeout.
import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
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
const retention = 12 * 60 * 60 * 1000;
const worktrees = join(homedir(), ".codex", "worktrees");
const output = (value) => console.log(JSON.stringify(value, null, 2));

function validateName(task) {
  requireThat(
    /^[a-z][a-z0-9-]{0,39}$/.test(task),
    "Choose a lowercase task name (letters, digits and hyphens).",
  );
}
function folder(item) {
  validateName(item.task);
  requireThat(/^[a-f0-9]{12}$/.test(item.id), "Bad workspace ID");
  return join(worktrees, "savi-" + item.task + "-" + item.id, "savi");
}
function workdir(item) {
  return item.temporary ? folder(item) : primary;
}

function load() {
  return existsSync(registry) ? JSON.parse(readFileSync(registry, "utf8")) : [];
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
    const items = load();
    const save = () => {
      const tmp = registry + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify(items, null, 2), { flag: "wx" });
      renameSync(tmp, registry);
    };
    return action(items, save);
  } finally {
    rmdirSync(mutex);
  }
}

const head = (p) => run(p, "rev-parse", "HEAD");
const branch = (p) => run(p, "branch", "--show-current");
const edits = (p) =>
  run(p, "status", "--porcelain=v1", "-uall", "--ignore-submodules=none");
function pending(p, admin = run(p, "rev-parse", "--absolute-git-dir")) {
  return [
    "index.lock",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "rebase-apply",
    "rebase-merge",
    "BISECT_START",
    "REVERT_HEAD",
    "sequencer",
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
  const isolate = Boolean(
    parallel ||
    base ||
    busy ||
    !current ||
    ["main", "master"].includes(current) ||
    pending(primary) ||
    edits(primary),
  );
  const ref = base || "HEAD";
  const parent = run(
    primary,
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  );
  // Reserve non-overlapping ports under the same lock as the lease.
  const taken = new Set(items.filter((i) => !i.finished).map((i) => i.port));
  const free = Array.from({ length: 4000 }, (_, i) => 20000 + 6 * i).filter(
    (p) => !taken.has(p),
  );
  requireThat(free.length, "No free workspace port ranges");
  const item = {
    id,
    port: free[randomInt(free.length)],
    session: process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID,
    task,
    parent,
    started: Date.now(),
    temporary: isolate,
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
  output({
    ...item,
    path: workdir(item),
    disk: disk(),
    note: isolate
      ? "Use only this folder. Base is a committed snapshot."
      : "You hold the primary checkout until finish.",
  });
}

function finish(items, save, args) {
  const [id, flag] = args;
  requireThat(
    args.length === 1 || (args.length === 2 && flag === "--park"),
    "finish ID [--park]",
  );
  const index = items.findIndex((item) => item.id === id);
  const item = items[index];
  requireThat(item && !item.finished, "Unknown or released lease");
  const session =
    process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID;
  requireThat(
    !session || !item.session || session === item.session,
    "This lease belongs to a different session.",
  );
  const p = workdir(item);
  requireThat(
    branch(p) === item.branch && !pending(p),
    "Branch changed or Git operation pending. Lease retained.",
  );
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
  return { item, dirty, p };
}

function registered() {
  return run(primary, "worktree", "list", "--porcelain", "-z")
    .split("\0\0")
    .filter(Boolean)
    .map((record) => {
      const [line, ...details] = record.split("\0");
      return { path: resolve(line.slice(9)), details };
    });
}

const cacheKeys = [
  "node_modules",
  "target",
  "apps/mobile/node_modules",
  "apps/desktop/node_modules",
  "apps/web/node_modules",
  "packages/ui/node_modules",
  "packages/shared/node_modules",
  ".test-runtime/mobile-review",
];

const entryAt = (p) => lstatSync(p, { throwIfNoEntry: false });
function cacheDirs(p) {
  return cacheKeys.filter((key) => entryAt(join(p, key)));
}

// An older checkout may have borrowed dependencies via a Windows junction.
// Move only the link itself, and only for a known sibling dependency root.
function validCache(p, key, trees) {
  const d = join(p, key);
  const entry = lstatSync(d);
  if (entry.isDirectory()) return realpathSync(d) === d;
  if (
    !entry.isSymbolicLink() ||
    !key.endsWith("node_modules") ||
    realpathSync(dirname(d)) !== dirname(d) ||
    !existsSync(d)
  )
    return false;
  const target = realpathSync(d);
  return (
    trees.some((t) => t.path !== p && join(t.path, key) === target) &&
    lstatSync(target).isDirectory()
  );
}

function borrowed(p, trees) {
  for (const tree of trees) {
    if (tree.path === p) continue;
    for (const key of cacheKeys) {
      const d = join(tree.path, key);
      if (!entryAt(d)?.isSymbolicLink() || !existsSync(d)) continue;
      const target = realpathSync(d);
      if (target === p || target.startsWith(p + sep)) return true;
    }
  }
  return false;
}

function disk() {
  const info = statfsSync(worktreesRoot());
  const freeBytes = info.bavail * info.bsize;
  return { freeBytes, low: freeBytes < 15e9, warningBytes: 15e9 };
}

function worktreesRoot() {
  return existsSync(worktrees) ? worktrees : homedir();
}

function inventory() {
  const trees = registered();
  const refs = new Map(
    run(
      primary,
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "refs/heads",
      "refs/remotes/origin/main",
      "refs/savi/finished",
    )
      .split("\n")
      .map((line) => line.split(" ")),
  );
  const bases = ["refs/heads/main", "refs/remotes/origin/main"]
    .map((ref) => refs.get(ref))
    .filter(Boolean);
  const included = new Set(
    run(primary, "rev-list", "HEAD", ...bases).split("\n"),
  );
  return { trees, refs, included };
}

const pin = (item) => "refs/savi/finished/" + item.id;
const ref = (item) => "refs/heads/" + item.branch;

function sameRelease(a, b) {
  return (
    b &&
    a.id === b.id &&
    a.task === b.task &&
    a.temporary &&
    b.temporary &&
    a.finished &&
    a.finished === b.finished &&
    a.tip === b.tip &&
    a.parent === b.parent &&
    a.branch === b.branch
  );
}

function policy(item, snapshot, archive) {
  if (!item.temporary || !item.finished) return "active";
  const p = folder(item);
  const { refs, trees, included } = snapshot;
  const entry = trees.find((tree) => tree.path === p);
  if (
    item.branch !== "work/" + item.task + "-" + item.id ||
    !/^[a-f0-9]{40,64}$/.test(item.tip) ||
    refs.get(ref(item)) !== item.tip ||
    refs.get(pin(item)) !== item.tip
  ) {
    return "branch or saved commit changed";
  }
  if (!entry || !existsSync(p)) {
    const moved = trees.some((t) => t.details.includes("branch " + ref(item)));
    if (
      archive &&
      !entry &&
      !moved &&
      !existsSync(p) &&
      !lstatSync(p, { throwIfNoEntry: false })
    )
      return "stale record";
    return "missing or moved";
  }
  if (
    !entry.details.includes("HEAD " + item.tip) ||
    !entry.details.includes("branch " + ref(item)) ||
    entry.details.some((s) => /^(locked|prunable)/.test(s))
  ) {
    return "locked or unavailable";
  }
  // A review that made no commits needs no task-name heuristic.
  if (archive || item.tip === item.parent || included.has(item.tip)) {
    return null;
  }
  if (!(Date.now() - item.finished >= retention)) return "grace period";
  return item.park ? null : "pending integration";
}

function validateTree(item, trees) {
  const p = folder(item);
  if (
    realpathSync(p) !== p ||
    !lstatSync(p).isDirectory() ||
    !lstatSync(join(p, ".git")).isFile()
  )
    return "path changed";
  const [top, dir, admin, tip, current] = run(
    p,
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-common-dir",
    "--absolute-git-dir",
    "HEAD",
    "--abbrev-ref",
    "HEAD",
  ).split("\n");
  if (
    realpathSync(top) !== p ||
    realpathSync(dir) !== common ||
    dirname(realpathSync(admin)) !== join(common, "worktrees") ||
    existsSync(join(admin, "locked")) ||
    pending(p, admin) ||
    current !== item.branch ||
    tip !== item.tip
  ) {
    return "path or Git state changed";
  }
  const caches = cacheDirs(p);
  for (const key of caches) {
    if (!validCache(p, key, trees)) return "unusual cache path";
  }
  const indexed = run(p, "ls-files", "-v", "-z").split("\0");
  if (indexed.some((row) => /^[a-zS] /.test(row))) {
    return "hidden index flags";
  }
  if (
    indexed.some((row) =>
      caches.some(
        (key) => row.slice(2) === key || row.slice(2).startsWith(key + "/"),
      ),
    )
  ) {
    return "tracked build files";
  }
  const status = run(
    p,
    "status",
    "--porcelain=v1",
    "-uall",
    "--ignore-submodules=none",
    "--ignored=matching",
    "-z",
  ).split("\0");
  for (const row of status.filter(Boolean)) {
    if (!row.startsWith("!! ")) return "outstanding files";
    if (
      !caches.some(
        (key) => row === "!! " + key || row.startsWith("!! " + key + "/"),
      )
    ) {
      return "local or ignored files";
    }
  }
  return borrowed(p, trees) ? "in use by another checkout" : null;
}

function retire(item) {
  const p = folder(item);
  const cache = join(directory, "saved-builds", item.id);
  const moved = [];
  const trees = registered();
  requireThat(!borrowed(p, trees), "Another checkout needs this folder");
  try {
    for (const key of cacheDirs(p)) {
      const from = join(p, key);
      const to = join(cache, key);
      requireThat(
        validCache(p, key, trees) && !entryAt(to),
        "Build path changed",
      );
      mkdirSync(dirname(to), { recursive: true });
      requireThat(
        realpathSync(dirname(to)) === dirname(to),
        "Redirected build archive",
      );
      renameSync(from, to);
      moved.push([from, to]);
    }
    requireThat(
      !validateTree(item, trees) &&
        !cacheDirs(p).length &&
        run(primary, "rev-parse", "--verify", pin(item)) === item.tip,
      "Files changed during retirement",
    );
    run(primary, "worktree", "remove", p);
  } catch (e) {
    for (const [from, to] of moved.reverse()) {
      if (existsSync(p) && !entryAt(from)) renameSync(to, from);
    }
    throw e;
  }
  try {
    rmdirSync(dirname(p));
  } catch {
    /* Keep unrelated files. */
  }
  return moved.length ? cache : null;
}

// Serialize retirement per ID. Git checks and slow disk operations must
// never hold the registry lock needed by other agents to start or finish.
function applyOne(item, report, stale) {
  const lock = join(directory, "removing-" + item.id);
  mkdirSync(lock);
  try {
    const found = load().find((v) => v.id === item.id);
    requireThat(sameRelease(item, found), "Lease changed");
    if (stale) {
      requireThat(
        !existsSync(folder(item)) &&
          !registered().some(
            (t) =>
              t.path === folder(item) ||
              t.details.includes("branch " + ref(item)),
          ),
        "Tree reappeared",
      );
    } else {
      report.savedBuilds = retire(item);
    }
    locked((items, save) => {
      const i = items.findIndex((v) => sameRelease(item, v));
      requireThat(i !== -1, "Lease changed during retirement");
      items.splice(i, 1);
      save();
    });
    report.state = stale ? "reconciled" : "retired";
  } finally {
    rmdirSync(lock);
  }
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
        if (
          !item.isDirectory() ||
          item.isSymbolicLink() ||
          ["node_modules", "target", ".git"].includes(item.name)
        ) {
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

function check(item, snapshot, apply, archive) {
  const report = { ...item, path: workdir(item) };
  try {
    const reason = policy(item, snapshot, archive);
    report.state = reason || validateTree(item, snapshot.trees) || "eligible";
    if (apply && ["eligible", "stale record"].includes(report.state)) {
      applyOne(item, report, report.state === "stale record");
    }
  } catch (e) {
    report.state = "blocked";
    report.error = e.message;
    process.exitCode = 1;
  }
  return report;
}

function inspect(items, apply, releaseFile) {
  const snapshot = inventory();
  const releases = releaseFile
    ? JSON.parse(readFileSync(releaseFile, "utf8"))
    : [];
  const reports = items.map((item) => {
    const archive = releases.some((v) => sameRelease(item, v));
    if (releaseFile && !archive) {
      return { id: item.id, path: workdir(item), state: "excluded" };
    }
    return check(item, snapshot, apply, archive);
  });
  const unmanaged = snapshot.trees
    .map((t) => t.path)
    .filter((p) => p !== primary && !reports.some((v) => v.path === p));
  output({
    primary,
    branch: branch(primary),
    unmanaged,
    reports,
    disk: disk(),
    ...(op === "audit" ? audit(snapshot.trees) : {}),
  });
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
      ["index.patch", ["--cached"]],
      ["files.patch", []],
    ]) {
      run(
        p,
        "diff",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        "--output=" + join(dir, file),
        ...flags,
      );
    }
    const untracked = run(p, "ls-files", "--others", "--exclude-standard", "-z")
      .split("\0")
      .filter(Boolean);
    for (const name of untracked) {
      const target = join(dir, "untracked", name);
      requireThat(
        lstatSync(join(p, name)).isFile(),
        "Back up non-regular file separately in " + p,
      );
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(p, name), target);
    }
  }
  writeFileSync(join(dest, "worktrees.json"), JSON.stringify(rows, null, 2));
  output({ dest, worktrees: rows.length, excludes: "ignored files" });
}

const [op = "status", ...args] = process.argv.slice(2);
try {
  requireThat(
    realpathSync(join(primary, ".git")) === common,
    "Run from the main Savi repository or a registered worktree",
  );
  if (op === "start") {
    locked((items, save) => start(items, save, args));
  } else if (op === "finish") {
    const done = locked((items, save) => finish(items, save, args));
    const cleanup = done.item.temporary
      ? check(done.item, inventory(), true, false)
      : { state: "primary" };
    output({
      released: done.item.id,
      dirty: done.dirty,
      path: done.p,
      cleanup,
      disk: disk(),
    });
  } else if (op === "backup") {
    backup();
  } else if (["status", "audit", "cleanup"].includes(op)) {
    const apply = op === "cleanup" && args[0] === "--apply";
    if (apply) args.shift();
    const file =
      op === "cleanup" && args[0] === "--archive-released" && args.length === 2
        ? args[1]
        : null;
    requireThat(!args.length || file, "Unexpected arguments");
    inspect(load(), apply, file);
  } else {
    throw new Error("Expected start, finish, status, audit, backup or cleanup");
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
