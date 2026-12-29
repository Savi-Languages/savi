#!/usr/bin/env node
// Serialize allocation and retirement across Claude, Codex and shells.
// A lease is released by its owner, never by a timeout.
import { randomInt, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  requireThat,
  run,
  common,
  primary,
  worktrees,
  validateName,
  folder,
  workdir,
  head,
  branch,
  edits,
  pending,
  registered,
  entryAt,
  cacheDirs,
  validCache,
  borrowed,
  disk,
  inventory,
  pin,
  ref,
  sameRelease,
  policy,
  validateTree,
  audit,
} from "./workspace-inspection.mjs";
import { reservation, sessionId } from "./workspace-session.mjs";

const directory = join(common, "savi-workspaces");
const registry = join(directory, "leases.json");
const mutex = join(directory, "updating");
const output = (value) => console.log(JSON.stringify(value, null, 2));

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

function start(items, save, args) {
  const task = args.shift() ?? "";
  validateName(task);
  const parallel = args[0] === "--parallel";
  if (parallel) args.shift();
  let reason;
  if (args[0] === "--reason") {
    args.shift();
    reason = args.shift();
    requireThat(reason, "Missing --reason writer|compare|conflict");
  }
  const base = args[0] === "--base" && args.length === 2 ? args[1] : "";
  requireThat(
    !args.length || base,
    "start TASK [--parallel [--reason writer|compare|conflict]] [--base REF]",
  );
  const previous = reservation(items, { task, parallel, reason }, disk());
  const resolveCommit = (ref) => {
    const sha = ref + "^{commit}";
    return run(primary, "rev-parse", "--verify", "--end-of-options", sha);
  };
  if (previous) {
    const path = workdir(previous);
    requireThat(
      existsSync(path) &&
        realpathSync(path) === path &&
        realpathSync(run(path, "rev-parse", "--show-toplevel")) === path &&
        realpathSync(
          run(path, "rev-parse", "--path-format=absolute", "--git-common-dir"),
        ) === common &&
        branch(path) === previous.branch,
      "Check existing lease " + previous.id + " at " + path,
    );
    requireThat(
      !base || resolveCommit(base) === head(path),
      "Different base requested. Finish " +
        previous.id +
        " or use --parallel --reason compare with a distinct task.",
    );
    return output({
      ...previous,
      path,
      reused: true,
      disk: disk(),
      note: "Continue in this workspace. Keep the existing lease ID.",
    });
  }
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
  const parent = resolveCommit(base || "HEAD");
  // Reserve non-overlapping ports under the same lock as the lease.
  const taken = new Set(items.filter((i) => !i.finished).map((i) => i.port));
  const free = Array.from({ length: 4000 }, (_, i) => 20000 + 6 * i).filter(
    (p) => !taken.has(p),
  );
  requireThat(free.length, "No free workspace port ranges");
  const item = {
    id,
    port: free[randomInt(free.length)],
    session: sessionId(),
    reason,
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
  const session = sessionId();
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
