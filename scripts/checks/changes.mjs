import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isChecked, overLongLines } from "../line-width.mjs";
import { language, violation } from "./code-lines.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
export function git(...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 33554432,
  }).trimEnd();
}

// One Git process per snapshot. Starting git show for each staged path
// adds seconds to a normal commit on Windows.
function blobs(names) {
  if (!names.length) return new Map();
  const output = execFileSync("git", ["cat-file", "--batch", "-z"], {
    cwd: root,
    windowsHide: true,
    input: names.join("\0") + "\0",
    maxBuffer: 64 * 1024 * 1024,
  });
  let offset = 0;
  const result = new Map();
  for (const name of names) {
    const end = output.indexOf(10, offset);
    const header = output.toString("utf8", offset, end);
    const length = Number(header.match(/ blob (\d+)$/)?.[1]);
    if (!Number.isInteger(length)) throw Error("Cannot read " + name);
    offset = end + 1;
    result.set(name, output.toString("utf8", offset, offset + length));
    offset += length + 1;
  }
  return result;
}

export function changes(base, target) {
  const args = [base];
  if (target) args.push(target);
  const files = git(
    "diff",
    "--no-renames",
    "--name-status",
    "-z",
    ...args,
  ).split("\0");
  const changed = new Map();
  for (let i = 0; i + 1 < files.length; i += 2)
    changed.set(files[i + 1], files[i]);
  if (!target)
    for (const file of git("ls-files", "--others", "--exclude-standard", "-z")
      .split("\0")
      .filter(Boolean))
      changed.set(file, "A");
  const revision = target === "--cached" ? "" : target;
  const names = [];
  for (const [p, kind] of changed) {
    const review = isChecked(p) || p.endsWith(".sql");
    if (review && kind !== "A" && /\.(tsx?|rs|sql)$/.test(p))
      names.push(base + ":" + p);
    if (target && kind !== "D" && (review || language(p)))
      names.push(revision + ":" + p);
  }
  const content = blobs(names);
  const read = (path, old = false) => {
    const kind = changed.get(path);
    if (old ? kind === "A" : kind === "D") return "";
    if (!old && !target)
      return existsSync(root + path) ? readFileSync(root + path, "utf8") : "";
    const key = (old ? base : revision) + ":" + path;
    if (!content.has(key)) throw Error("Missing snapshot " + key);
    return content.get(key);
  };
  return { changed, read };
}

const slug = (path) =>
  path
    .toLowerCase()
    .replace(/^\/v2\//, "")
    .replace(/[{}:*]/g, "")
    .replaceAll("/", "-");

export function references(file, text) {
  const docs = new Map();
  const add = (doc, value) =>
    docs.set(doc, (docs.get(doc) ?? "") + value.replace(/\s+/g, ""));
  const owner = file.split("/")[1]?.replace("savi-", "");
  const routes = /\.route\s*\(\s*"([^"]+)"\s*,([\s\S]*?)\)\s*,?\s*\)/g;
  for (const [, path, body] of text.matchAll(routes)) {
    const methods = /\b(get|post|put|patch|delete|head|options)\s*\(([^()]+)/g;
    for (const [, method, handler] of body.matchAll(methods)) {
      const doc = "docs/" + owner + "-api/" + method + "-" + slug(path) + ".md";
      add(doc, path + handler);
    }
  }
  // A description of ALTER TABLE ADD COLUMN omits the table name. Matching
  // that phrase as a statement would consume the next migration up to its ;.
  const sql = new RegExp(
    "\\b((?:create|alter(?!\\s+table\\s+add\\s+column\\b)|drop)" +
      "\\s+table\\s+" +
      "(?:if\\s+(?:not\\s+)?exists\\s+)?" +
      '(?:\\w+\\.)?["\\x60]?(\\w+)[^;]*;)',
    "gi",
  );
  for (const [, statement, table] of text.matchAll(sql))
    add("docs/database/" + table.toLowerCase() + ".md", statement);
  return docs;
}

export function compareReferences(file, old, text, changed) {
  const before = references(file, old);
  const after = references(file, text);
  const errors = [];
  for (const doc of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(doc) === after.get(doc)) continue;
    if (!changed.has(doc) || (after.has(doc) && changed.get(doc) === "D"))
      errors.push(file + ": update " + doc + " in the same commit");
  }
  return errors;
}

export function reviewSource(file, text) {
  const errors = [];
  const notices = [];
  const host = /^(apps\/(web|desktop|mobile)|packages\/ui)\/src\//;
  if (!host.test(file) || !/\.tsx?$/.test(file) || file.includes(".test."))
    return { errors, notices };
  if (
    /\bcatch(?:\s*\([^)]*\))?\s*\{\s*\}/.test(text) ||
    /\.catch\(\s*\(\)\s*=>\s*\{\s*\}\s*\)/.test(text)
  )
    errors.push(file + ": handle the failure or explain intentional recovery");
  if (
    /\b(?:title|placeholder|aria-label)\s*=\s*["'][^"']*\bSavi\b/.test(text) ||
    />[^<>{}\n]*\bSavi\b/.test(text)
  )
    notices.push(file + ": check product copy for Soak");
  return { errors, notices };
}

export function audit({ changed, read }, fast = false) {
  const errors = [],
    notices = [];
  for (const [p, kind] of changed) {
    const review = isChecked(p);
    if (!review && (kind === "D" || !language(p))) continue;
    const now = read(p);
    const issue = kind !== "D" && violation(p, now);
    if (issue) errors.push(issue);
    if (!review) continue;
    const source = /^crates\/savi-(?:daemon|cloud|core)\/src\/.*\.rs$/;
    if (!fast && !source.test(p) && !/\.tsx?$/.test(p)) continue;
    if (fast && kind !== "D") {
      for (const { line } of overLongLines(now))
        errors.push(p + ":" + line + " exceeds 80 columns");
    }
    if (source.test(p) && !p.endsWith("/tests.rs"))
      errors.push(...compareReferences(p, read(p, true), now, changed));
    if (/\.tsx?$/.test(p)) {
      const old = read(p, true);
      const original = new Set(old.split(/\r?\n/));
      const added = now.split(/\r?\n/).filter((line) => !original.has(line));
      const result = reviewSource(p, added.join("\n"));
      errors.push(...result.errors);
      notices.push(...result.notices);
    }
  }
  for (const [p] of changed) {
    if (/^crates\/savi-\w+\/migrations\/.*\.sql$/.test(p)) {
      const before = read(p, true),
        after = read(p);
      errors.push(...compareReferences(p, before, after, changed));
      if (
        !errors.length &&
        ![...changed.keys()].some((k) => k.startsWith("docs/database/"))
      )
        errors.push(p + ": update the affected database reference");
    }
  }
  return { errors, notices };
}
