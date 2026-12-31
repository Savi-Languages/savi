import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isChecked } from "../line-width.mjs";
import { language } from "./code-lines.mjs";
import { baselinePath } from "./import-cycle-baseline.mjs";
import { parsePolicy, policyPath } from "./size-policy.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));

function run(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 33554432,
  }).trimEnd();
}

export const git = (...args) => run(repository, ...args);

export function commitsSince(base, head, root = repository) {
  // Integration branches can carry years of equivalent, rebased history.
  // Audit individual commits since the verification script first shipped.
  const introduction = run(
    root,
    "log",
    "-1",
    "--diff-filter=A",
    "--format=%H",
    head,
    "--",
    "scripts/verify.mjs",
  );
  if (!introduction) return [];
  const rows = run(
    root,
    "rev-list",
    "--parents",
    head,
    "^" + base,
    "^" + introduction,
  );
  return rows
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [sha, ...parents] = row.split(" ");
      return { sha, merge: parents.length > 1 };
    });
}

// Batch by snapshot. Running git show per staged path is slow on Windows.
function blobs(root, names) {
  if (!names.size) return new Map();
  const output = execFileSync("git", ["cat-file", "--batch", "-z"], {
    cwd: root,
    windowsHide: true,
    input: [...names].join("\0") + "\0",
    maxBuffer: 64 * 1024 * 1024,
  });
  let offset = 0;
  const result = new Map();
  for (const name of names) {
    const end = output.indexOf(10, offset);
    const header = output.toString("utf8", offset, end);
    offset = end + 1;
    if (header.endsWith(" missing")) continue;
    const length = Number(header.match(/ blob (\d+)$/)?.[1]);
    if (!Number.isInteger(length)) throw Error("Cannot read " + name);
    result.set(name, output.toString("utf8", offset, offset + length));
    offset += length + 1;
  }
  return result;
}

function diffFiles(root, base, target) {
  const refs = target ? [base, target] : [base];
  const files = run(
    root,
    "diff",
    "--no-renames",
    "--name-status",
    "-z",
    ...refs,
  ).split("\0");
  const changed = new Map();
  for (let i = 0; i + 1 < files.length; i += 2)
    changed.set(files[i + 1], files[i]);
  if (!target) {
    const others = run(
      root,
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    );
    for (const path of others.split("\0").filter(Boolean))
      changed.set(path, "A");
  }
  return changed;
}

function snapshotKeys(changed, base, revision, target) {
  const names = new Set();
  if (target) names.add(revision + ":" + policyPath);
  if (changed.has(policyPath)) names.add(base + ":" + policyPath);
  if (changed.has(baselinePath)) {
    names.add(base + ":" + baselinePath);
    if (target) names.add(revision + ":" + baselinePath);
  }
  for (const [path, kind] of changed) {
    const source = isChecked(path) || path.endsWith(".sql") || language(path);
    if (!source) continue;
    if (kind !== "A" && /\.(?:[cm]?[jt]sx?|rs|sql)$/i.test(path))
      names.add(base + ":" + path);
    if (target && kind !== "D") names.add(revision + ":" + path);
  }
  return names;
}

function reader({ root, changed, target, base, revision, content }) {
  return (path, old = false) => {
    const kind = changed.get(path);
    if (old ? kind === "A" : kind === "D") return "";
    if (!old && !target) {
      const file = join(root, path);
      if (existsSync(file)) return readFileSync(file, "utf8");
      return path === policyPath && !kind ? "[]" : "";
    }
    const key = (old ? base : revision) + ":" + path;
    if (!content.has(key)) {
      // The policy did not exist in older commits. A nonexistent request
      // target is checked as an unused exception, never a passing waiver.
      if (path === policyPath && !kind) return "[]";
      if (!kind && !old) return "";
      throw Error("Missing snapshot " + key);
    }
    return content.get(key);
  };
}

export function changes(base, target, root = repository) {
  const changed = diffFiles(root, base, target);
  const revision = target === "--cached" ? "" : target;
  const content = blobs(root, snapshotKeys(changed, base, revision, target));
  const read = reader({ root, changed, target, base, revision, content });
  if (changed.get(policyPath) === "D")
    throw Error("Keep " + policyPath + " and remove individual entries.");
  const policy = parsePolicy(read(policyPath));
  let basePolicy = policy;
  const affected = new Set();
  if (changed.has(policyPath)) {
    basePolicy =
      changed.get(policyPath) === "A"
        ? new Map()
        : parsePolicy(read(policyPath, true));
    // A policy-only change can leave an unchanged source file over the limit.
    for (const path of [...basePolicy.keys(), ...policy.keys()])
      if (!changed.has(path)) affected.add(path);
    if (target) {
      const keys = new Set([...affected].map((p) => revision + ":" + p));
      for (const [key, text] of blobs(root, keys)) content.set(key, text);
    }
  }
  return { changed, read, policy, basePolicy, affected };
}
