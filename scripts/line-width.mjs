#!/usr/bin/env node
// An 80-column limit for the repo, enforced absolutely.
//
// Every tracked `.rs`/`.ts`/`.tsx`/`.mjs`/`.js`/`.css`/`.sh`/`.toml`/`.yml`
// line is at or under 80 columns, and this fails the build if one is not.
// There is no baseline and no allowance: a long line is a long line.
//
// It did start as a ratchet, over a recorded backlog of 9441 lines, because
// reformatting them all at once looked unsafe — most were prompt text, where
// a newline changes what the model receives. That turned out to be solvable
// rather than unavoidable:
//
//   Rust    `concat!` joins string literals at compile time and accepts RAW
//           literals, so a prompt becomes several literals with the same
//           value. The join is exact, so the split can fall anywhere — which
//           is what made it work on Japanese and on space-free JSON.
//   TS      A `\` line continuation inside a template literal produces
//           nothing, so prompts wrap at column 0 where their paragraphs
//           already sat.
//
// With those two, nothing had to be left over, and the baseline became dead
// weight. `scripts/` holds the tools that got the repo there:
// wrap-comments, split-strings, concat-raw-strings, wrap-template-lines,
// wrap-args, move-trailing-comments, wrap-test-names, brace-jsx-attrs.
//
//   node scripts/line-width.mjs            check (the default)
//   node scripts/line-width.mjs --all      list every over-long line
//
// It runs in the regular suite through `scripts/line-width.test.mjs`, which
// `pnpm test:scripts` picks up — and which CI already runs on all three Rust
// legs, so this needed no workflow change.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LIMIT = 80;

/** The repo root, however this is invoked. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Where a column limit earns its keep: code a human reads side by side with
 * other code.
 *
 * `.md` is deliberately absent. Hard-wrapping prose at 80 makes every later
 * edit reflow a paragraph, so the diff for a one-word change is the whole
 * block — and docs are read in editors that soft-wrap anyway. `.json` is
 * absent because it is data far more often than it is source.
 */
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

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
