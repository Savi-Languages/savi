// Read Git and filesystem state without reserving or retiring a workspace.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  realpathSync,
  readdirSync,
  statfsSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

const here = dirname(dirname(fileURLToPath(import.meta.url)));
export const run = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
export const common = realpathSync(
  run(here, "rev-parse", "--path-format=absolute", "--git-common-dir"),
);
export const primary = dirname(common);
const retention = 12 * 60 * 60 * 1000;
export const worktrees = join(homedir(), ".codex", "worktrees");
export function validateName(task) {
  requireThat(
    /^[a-z][a-z0-9-]{0,39}$/.test(task),
    "Choose a lowercase task name (letters, digits and hyphens).",
  );
}
export function folder(item) {
  validateName(item.task);
  requireThat(/^[a-f0-9]{12}$/.test(item.id), "Bad workspace ID");
  return join(worktrees, "savi-" + item.task + "-" + item.id, "savi");
}
export function workdir(item) {
  return item.temporary ? folder(item) : primary;
}

export const head = (p) => run(p, "rev-parse", "HEAD");
export const branch = (p) => run(p, "branch", "--show-current");
export const edits = (p) =>
  run(p, "status", "--porcelain=v1", "-uall", "--ignore-submodules=none");
export function pending(p, admin = run(p, "rev-parse", "--absolute-git-dir")) {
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

export function registered() {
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
  "apps/extension/node_modules",
  "apps/web/node_modules",
  "packages/ui/node_modules",
  "packages/shared/node_modules",
  ".test-runtime/mobile-review",
];

export const entryAt = (p) => lstatSync(p, { throwIfNoEntry: false });
export function cacheDirs(p) {
  return cacheKeys.filter((key) => entryAt(join(p, key)));
}

// An older checkout may have borrowed dependencies via a Windows junction.
// Move only the link itself, and only for a known sibling dependency root.
export function validCache(p, key, trees) {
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

export function borrowed(p, trees) {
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

export function disk() {
  const info = statfsSync(worktreesRoot());
  const freeBytes = info.bavail * info.bsize;
  return { freeBytes, low: freeBytes < 15e9, warningBytes: 15e9 };
}

function worktreesRoot() {
  return existsSync(worktrees) ? worktrees : homedir();
}

export function inventory() {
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

export const pin = (item) => "refs/savi/finished/" + item.id;
export const ref = (item) => "refs/heads/" + item.branch;

export function sameRelease(a, b) {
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

export function policy(item, snapshot, archive) {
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

export function validateTree(item, trees) {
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

export function audit(trees) {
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
