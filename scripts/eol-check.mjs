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
//   node scripts/eol-check.mjs

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

/** Are the attributes actually in effect for these files? */
export function attributesApply(rows) {
  return rows.some((r) => /eol=lf/.test(r.attr));
}

function main() {
  const out = execFileSync("git", ["ls-files", "--eol", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const rows = parseEol(out);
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
  console.error(
    [
      "`.gitattributes` IS in effect, so only the files on disk are stale.",
      "Commit or stash anything uncommitted, then:",
      "",
      "    git checkout-index -a -f",
      "",
      "If that leaves them CRLF, Git's own config is fighting the",
      "attribute — check it and force a rewrite:",
      "",
      "    git config --show-origin core.autocrlf",
      "    git config core.autocrlf false",
      "    git rm --cached -r .",
      "    git reset --hard",
    ].join("\n"),
  );
  return 1;
}

if (isMain(import.meta.url)) {
  process.exit(main());
}
