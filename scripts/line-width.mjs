#!/usr/bin/env node
// An 80-column limit for the repo, enforced as a RATCHET.
//
// Why not a formatter. There is none in this repo — no Prettier, no ESLint,
// no rustfmt.toml — and introducing one here would not have been a style
// change, it would have been a rewrite: `cargo fmt --check` reports 2154
// diffs across 109 files at rustfmt's DEFAULT 100 columns, before anyone asks
// for 80. Across hand-written source, 12592 lines of 150995 are over 80
// already. A single commit that touched all of them would conflict with every
// parallel worktree this project runs on, and it would land as one unreadable
// diff on top of the feature it was asked for.
//
// Worse, it would not be safe. The long lines here are overwhelmingly prompt
// text — template literals in lib/chat/prompt/ and `#[error(...)]` strings —
// and a newline inside a template literal CHANGES WHAT THE MODEL RECEIVES. A
// mechanical reflow would silently edit the prompts, and the tests that would
// catch it are the ones nobody can write.
//
// So: a baseline, and a ratchet. Every file's current count of over-long
// lines is recorded in `.line-width-baseline.json`. The check fails when a
// count goes UP, or when a file with no entry grows its first one. New code
// is held to 80 from today; the backlog is paid down by whoever is already
// editing a file, with `--update` to bank it. Nothing has to be reformatted
// for this to start working, and nothing can get worse while it runs.
//
//   node scripts/line-width.mjs            check (the default)
//   node scripts/line-width.mjs --all      list every over-long line
//   node scripts/line-width.mjs --update   rewrite the baseline
//
// It runs in the regular suite through `scripts/line-width.test.mjs`, which
// `pnpm test:scripts` picks up — and which CI already runs on all three Rust
// legs, so this needed no workflow change.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LIMIT = 80;

/** The repo root, however this is invoked. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE_PATH = join(ROOT, ".line-width-baseline.json");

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

export function readBaseline(path = BASELINE_PATH) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed.files ?? {};
  } catch {
    return {};
  }
}

/**
 * Compare a scan against a baseline.
 *
 * `regressions` is what fails the build: a file over its allowance, with the
 * lines that are over-long so the author has somewhere to look. `improved` is
 * what to bank with `--update`. A file whose count is UNDER its baseline
 * passes — failing someone for making things better is how a ratchet gets
 * switched off.
 */
export function compare(violations, baseline) {
  const regressions = [];
  const improved = [];
  for (const [path, found] of Object.entries(violations)) {
    const allowed = baseline[path] ?? 0;
    if (found.length > allowed) {
      regressions.push({ path, allowed, actual: found.length, lines: found });
    } else if (found.length < allowed) {
      improved.push({ path, allowed, actual: found.length });
    }
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if (!(path in violations) && allowed > 0) {
      improved.push({ path, allowed, actual: 0 });
    }
  }
  return { regressions, improved };
}

function writeBaseline(violations, path = BASELINE_PATH) {
  const files = {};
  for (const key of Object.keys(violations).sort()) {
    files[key] = violations[key].length;
  }
  const total = Object.values(files).reduce((a, b) => a + b, 0);
  const body = {
    _comment:
      `Lines over ${LIMIT} columns, per file, as of the last --update. ` +
      "The check fails when a count goes UP. Paying one down and running " +
      "`node scripts/line-width.mjs --update` is how the backlog shrinks.",
    limit: LIMIT,
    total,
    files,
  };
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
  return total;
}

function main(argv) {
  const read = (p) => readFileSync(join(ROOT, p), "utf8");
  const violations = scan(trackedFiles(), read);
  const total = Object.values(violations).reduce((a, v) => a + v.length, 0);

  if (argv.includes("--update")) {
    const banked = writeBaseline(violations);
    console.log(`baseline updated: ${banked} lines over ${LIMIT} columns`);
    return 0;
  }

  if (argv.includes("--all")) {
    for (const path of Object.keys(violations).sort()) {
      for (const { line, width } of violations[path]) {
        console.log(`${path}:${line}  ${width} columns`);
      }
    }
    console.log(`\n${total} lines over ${LIMIT} columns`);
    return 0;
  }

  const { regressions, improved } = compare(violations, readBaseline());
  if (regressions.length > 0) {
    console.error(`Lines over ${LIMIT} columns, in files that had fewer:\n`);
    for (const r of regressions) {
      console.error(`  ${r.path}  ${r.allowed} allowed, ${r.actual} found`);
      for (const { line, width } of r.lines) {
        console.error(`    ${r.path}:${line}  ${width} columns`);
      }
    }
    console.error(
      `\nWrap them at ${LIMIT}. A line that genuinely cannot be split (a ` +
        "URL, or prompt text where\na newline would change what the model " +
        "reads) is recorded, not wrapped:\n  node scripts/line-width.mjs " +
        "--update\nand say why in the commit message.",
    );
    return 1;
  }

  if (improved.length > 0) {
    const won = improved.reduce((a, i) => a + (i.allowed - i.actual), 0);
    console.log(
      `${won} line(s) shorter than the baseline allows, in ` +
        `${improved.length} file(s). Bank it:\n  node ` +
        "scripts/line-width.mjs --update",
    );
  }
  console.log(`line width ok: ${total} over ${LIMIT}, none of them new`);
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
