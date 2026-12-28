#!/usr/bin/env node
// Move a trailing comment onto its own line above, when the trailing comment
// is the only reason the line is over 80.
//
// These are the lines no other pass can touch, and the reason is worth
// stating: `send(&app, post("/v2/events", r)).await; // first time: stores 1`
// is 81 columns of which the code is 52. Breaking the argument list does not
// help — rustfmt sees code that fits, rejoins it, and the comment is over
// again, which is exactly what happened and cost a pass of wrap-args.mjs.
// Shortening the comment loses what it says. The only move left is to put it
// above the line.
//
// ## Why it is safe
//
// A comment's position has no effect on behaviour. What it CAN change is
// which line a reader thinks it refers to, so this only ever moves a comment
// up to the statement it was already attached to, at the same indentation,
// and it refuses in the cases where attachment is ambiguous (see below).
//
// ## What it refuses
//
// A line that is over the limit on its own merits, since moving the comment
// would not fix it. A line whose comment would not FIT above either. A `//!`
// inner-doc or `///` doc comment, which is attached to the item that follows
// and cannot be moved without changing what it documents. And a comment on a
// line that opens a block (`{` with nothing closing it), where the comment
// usually describes the block rather than the opening statement.
//
//   node scripts/format/move-trailing-comments.mjs --check
//   node scripts/format/move-trailing-comments.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";
import { trailingCommentAt } from "./wrap-args.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The replacement lines for one line, or null to leave it alone. */
export function moveComment(line, limit = LIMIT) {
  if (line.replace(/\r$/, "").length <= limit) return null;
  // A line that is itself inside a block comment (`* …`, `/** …`). One line
  // cannot say whether `*` opens a JSDoc continuation or a multiplication, and
  // moving text out of a comment is how `vite-env.d.ts` was corrupted, so the
  // rewriter refuses rather than guesses.
  if (/^\s*(\/\*|\*)/.test(line)) return null;
  const at = trailingCommentAt(line);
  if (at === -1) return null;

  const code = line.slice(0, at).trimEnd();
  const comment = line.slice(at).trimEnd();
  // Over on its own merits: a different pass's problem.
  if (code.length > limit) return null;
  // A doc comment belongs to what FOLLOWS it; moving it above this line would
  // attach it to the wrong thing.
  if (/^\/\/[/!]/.test(comment)) return null;

  const indent = /^\s*/.exec(line)[0];
  const above = `${indent}${comment}`;
  if (above.length > limit) return null;
  // A line that opens a block: the comment is usually about the block.
  if (/[{([]$/.test(code)) return null;

  return [above, code];
}

export function moveText(text, limit = LIMIT) {
  const out = [];
  let moved = 0;
  for (const line of text.split("\n")) {
    const replacement = moveComment(line, limit);
    if (replacement) {
      out.push(...replacement);
      moved += 1;
    } else {
      out.push(line);
    }
  }
  return { text: out.join("\n"), moved };
}

const KINDS = new Set([".rs", ".ts", ".tsx", ".mjs", ".js"]);

function main(argv) {
  const check = argv.includes("--check");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p) && KINDS.has(extname(p)));

  let moved = 0;
  let touched = 0;
  for (const path of files) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = moveText(before);
    if (res.moved === 0 || res.text === before) continue;
    moved += res.moved;
    touched += 1;
    if (!check) writeFileSync(full, res.text);
  }
  console.log(
    `${check ? "would move" : "moved"} ${moved} trailing comment(s) in ` +
      `${touched} file(s)`,
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
