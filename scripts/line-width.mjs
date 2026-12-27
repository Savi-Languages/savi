#!/usr/bin/env node
// The browser workspace has its own Prettier check.
// Use --all to see every violation. Preserve prompt text when wrapping
// literals, since a new line can change what the model receives.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

export const LIMIT = 80;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Editors soft-wrap prose. Hard wrapping would obscure small wording edits.
export const EXTENSIONS = [
  ".rs",
  ".ts",
  ".tsx",
  ".mjs",
  ".js",
  ".css",
  ".sh",
  ".toml",
  ".yml",
  ".yaml",
];

/** Generated, vendored, or bundled: not anybody's to wrap. */
export const EXCLUDED = [
  "node_modules/",
  "/dist/",
  "dist-probe/",
  "/target/",
  "/data/",
  ".min.",
  "-lock.yaml",
  "-lock.json",
];

export function isChecked(path) {
  // Only this imported Yarn project uses its upstream 120-column formatter.
  if (path.startsWith("apps/extension/")) return false;
  if (EXCLUDED.some((bad) => `/${path}`.includes(bad))) return false;
  return EXTENSIONS.some((ext) => path.endsWith(ext));
}

/** Tracked files only, so an untracked scratch file is never a failure. */
function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter((p) => p !== "");
}

/** Every over-long line in one file's text, as `{ line, width }`. */
export function overLongLines(text, limit = LIMIT) {
  const found = [];
  text.split("\n").forEach((line, i) => {
    // A trailing \r on a CRLF checkout is not width anybody chose.
    const width = line.replace(/\r$/, "").length;
    if (width > limit) found.push({ line: i + 1, width });
  });
  return found;
}

/** `{ path: [{line, width}] }` for every checked file with a violation. */
export function scan(files, read) {
  const violations = {};
  for (const path of files) {
    if (!isChecked(path)) continue;
    const found = overLongLines(read(path));
    if (found.length > 0) violations[path] = found;
  }
  return violations;
}

function main(argv) {
  const read = (p) => readFileSync(join(ROOT, p), "utf8");
  const violations = scan(trackedFiles(), read);
  const total = Object.values(violations).reduce((a, v) => a + v.length, 0);
  const listing = Object.keys(violations)
    .sort()
    .flatMap((path) =>
      violations[path].map(
        ({ line, width }) => `${path}:${line}  ${width} columns`,
      ),
    );

  if (argv.includes("--all")) {
    for (const row of listing) console.log(row);
    console.log(`\n${total} lines over ${LIMIT} columns`);
    return 0;
  }

  if (total > 0) {
    console.error(`${total} line(s) over ${LIMIT} columns:\n`);
    for (const row of listing) console.error(`  ${row}`);
    console.error(
      `\nWrap them at ${LIMIT}. The tools in scripts/ do most of it: ` +
        "wrap-comments for prose,\nsplit-strings and concat-raw-strings for " +
        "literals, wrap-template-lines for\nprompts, wrap-args for Rust " +
        "comma lists, brace-jsx-attrs for Tailwind.\nThere is no allowance " +
        "list, deliberately: everything here was solvable.",
    );
    return 1;
  }

  console.log(`line width ok: nothing over ${LIMIT} columns`);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
