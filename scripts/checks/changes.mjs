import { isChecked, overLongLines } from "../line-width.mjs";
import { reviewStructure } from "./structure-review.mjs";
export { changes, git } from "./snapshots.mjs";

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

export function audit(snapshot, fast = false, report = true) {
  const { changed, read } = snapshot;
  const { errors, notices } = reviewStructure(snapshot, report);
  for (const [p, kind] of changed) {
    if (!isChecked(p)) continue;
    const now = read(p);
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
