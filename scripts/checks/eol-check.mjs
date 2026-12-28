#!/usr/bin/env node
// Which tracked files are CRLF in the working tree?
//
// This exists because `prettier --check` answers the question so badly.
// Prettier's `endOfLine` default is "lf", so one CRLF file is "needs
// formatting" and a CRLF checkout is all 335 of them — with no hint that
// line endings are involved at all. Diagnosing it took three round trips to
// a Windows machine, each one guessing from the file COUNT.
//
// `git ls-files --eol` knows exactly, and has all along:
//
//   i/lf    w/crlf  attr/text=auto eol=lf   the tree is stale
//   i/lf    w/crlf  attr/                   attributes not in effect
//   i/lf    w/lf    attr/text=auto eol=lf   fine
//   i/-text w/-text attr/-text              binary, not our business
//
// So: ask it, and say which files and what to do. Runs before prettier in
// `pnpm test`, because when both fail this is the cause and that is the
// symptom.
//
//   node scripts/checks/eol-check.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** One `git ls-files --eol -z` record. */
const RECORD = /^i\/(\S+)\s+w\/(\S+)\s+attr\/(.*?)\t([\s\S]*)$/;

/**
 * Parse `git ls-files --eol -z` output.
 *
 * `-z` so a path with a space or a non-ASCII character cannot be
 * misparsed; the fields before the tab are fixed-width padded, which is
 * why the separator matched above is the TAB and not whitespace.
 */
export function parseEol(out) {
  return out
    .split("\0")
    .filter((r) => r !== "")
    .map((record) => {
      const m = RECORD.exec(record);
      if (!m) return null;
      return { index: m[1], worktree: m[2], attr: m[3].trim(), path: m[4] };
    })
    .filter((r) => r !== null);
}

/**
 * The files a text-mode tool will choke on.
 *
 * `-text` is binary and none of our business. `mixed` is worse than `crlf`
 * — a file with both — and is reported the same way.
 */
export function offenders(rows) {
  return rows.filter((r) => r.worktree === "crlf" || r.worktree === "mixed");
}

/**
 * CRLF -> LF, byte-exact for everything else.
 *
 * `latin1` maps each byte to one code unit and back, so a multi-byte UTF-8
 * sequence passes through untouched — decoding as UTF-8 and re-encoding
 * would be correct too, but this cannot be wrong on a stray invalid
 * sequence. A lone `\r` is left alone: it is not a line ending Git put
 * there, and rewriting it would change content rather than endings.
 */
export function toLf(buf) {
  return Buffer.from(buf.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
}

/**
 * The files `--fix` may rewrite: CRLF on disk, LF in the index.
 *
 * Both halves matter. A file that is CRLF in the INDEX is a different
 * problem — rewriting it would manufacture a diff against what was
 * committed — so it is reported and left for a person.
 */
export function fixable(rows) {
  return offenders(rows).filter((r) => r.index === "lf");
}

/** Rewrite one file in place; returns false when nothing needed doing. */
export function fixFile(path) {
  const before = readFileSync(path);
  const after = toLf(before);
  if (after.equals(before)) return false;
  writeFileSync(path, after);
  return true;
}

/** Are the attributes actually in effect for these files? */
export function attributesApply(rows) {
  return rows.some((r) => /eol=lf/.test(r.attr));
}

function readRows() {
  const out = execFileSync("git", ["ls-files", "--eol", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return parseEol(out);
}

/** Rewrite every fixable file, then say what happened. */
function fix(rows) {
  const todo = fixable(rows);
  let changed = 0;
  const failed = [];
  for (const r of todo) {
    try {
      if (fixFile(resolve(ROOT, r.path))) changed++;
    } catch (e) {
      // A locked file on Windows (an editor, an antivirus scan) is the
      // realistic failure, and one of them must not stop the other 700.
      failed.push(`${r.path}: ${e.message}`);
    }
  }
  console.log(`rewrote ${changed} file(s) from CRLF to LF`);
  for (const f of failed) console.error(`  could not rewrite ${f}`);
  return failed.length;
}

function main(argv) {
  let rows = readRows();
  if (argv.includes("--fix") && offenders(rows).length > 0) {
    const failures = fix(rows);
    rows = readRows();
    if (failures > 0) return 1;
  }
  const bad = offenders(rows);
  if (bad.length === 0) {
    console.log(`line endings ok: ${rows.length} tracked files, none CRLF`);
    return 0;
  }
  console.error(
    `${bad.length} of ${rows.length} tracked files are CRLF in the ` +
      `working tree:`,
  );
  for (const r of bad.slice(0, 10)) console.error(`  ${r.path}`);
  if (bad.length > 10) console.error(`  … and ${bad.length - 10} more`);
  console.error("");
  if (!attributesApply(rows)) {
    console.error(
      "`.gitattributes` is NOT in effect — no file reports `eol=lf`.\n" +
        "Pull first; it is committed at the repo root.",
    );
    return 1;
  }
  // Files that are CRLF in the INDEX cannot be fixed by rewriting the
  // working tree: that would make a diff against what was committed.
  const inIndex = bad.filter((r) => r.index !== "lf");
  if (inIndex.length > 0) {
    console.error(
      `${inIndex.length} of them are CRLF in the INDEX too, which --fix ` +
        "will not touch: that is a committed line ending, and rewriting " +
        "it would show up as a change. Look at those by hand.",
    );
    return 1;
  }
  console.error(
    [
      "`.gitattributes` IS in effect, so only the files on disk are stale.",
      "",
      "    pnpm lint:eol --fix",
      "",
      "rewrites each one from CRLF to LF directly. It does not go through",
      "Git, so it does not depend on Git's filters or its stat cache, both",
      "of which have left a tree CRLF and `git status` clean.",
    ].join("\n"),
  );
  return 1;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
