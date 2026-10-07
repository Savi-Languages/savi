#!/usr/bin/env node
// Reflow over-long COMMENT prose to 80 columns.
//
// The one job neither formatter will do. rustfmt's `wrap_comments` is
// nightly-only and Prettier does not touch comments at all, so after both run
// at 80 the comments are exactly what is left over — and in this repo that is
// a lot of text, because the comments carry the reasoning.
//
// It is deliberately timid. It reflows a run of consecutive comment lines ONLY
// when that run is plain prose: one indentation, one marker, no table pipes,
// no list bullets, no fenced or indented code, no banner rule, and no single
// word too long to fit on a line of its own. Anything else is left alone for a
// human, because a script that reflowed the ASCII tables and the indented
// examples in these files would do more damage than the long lines ever did.
//
// Trailing comments after code (`foo(); // why`) are also left: shortening one
// means moving it onto its own line above, which is a judgement about layout
// rather than about width.
//
//   node scripts/wrap-comments.mjs --check    report, change nothing
//   node scripts/wrap-comments.mjs            rewrite in place

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LIMIT, isChecked } from "./line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** `//`, `///`, `//!` for Rust and TS; `#` for shell and YAML; ` *` inside a
 *  block comment. Longest marker first so `///` is not read as `//`. */
const MARKERS = ["//!", "///", "//", "#", "*"];

/** Split a comment line into indentation, marker and text, or null. */
export function parseComment(line) {
  const match = /^(\s*)(\S+)(\s?)(.*)$/.exec(line);
  if (!match) return null;
  const [, indent, token, gap, rest] = match;
  const marker = MARKERS.find((m) => token === m);
  if (!marker) return null;
  // `#!/usr/bin/env node` is not prose, and `*/` closes a block.
  if (rest.startsWith("!") || token === "*/") return null;
  if (marker === "*" && gap === "" && rest !== "") return null;
  return { indent, marker, text: rest };
}

/** Text that must not be reflowed, because its SHAPE carries meaning. */
export function isStructural(text) {
  const t = text.trimEnd();
  if (t === "") return false; // a blank comment line is a paragraph break
  return (
    t.includes("|") || // an ASCII table
    /^[-*+]\s/.test(t) || // a bullet
    /^\d+[.)]\s/.test(t) || // a numbered step
    // A banner rule, or a section heading drawn with one. Two is enough:
    // the headings in FAULT_SUMMARIES read `══ CAUSE: the account ══`.
    /^[=═─—_-]{2,}/.test(t) ||
    /^\s/.test(text) || // indented: a code sample or a continuation
    /^```/.test(t)
  );
}

/** Greedy wrap, with no word ever broken. */
export function wrap(words, width) {
  const lines = [];
  let line = "";
  for (const word of words) {
    if (line === "") line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/**
 * Reflow one file's comment paragraphs.
 *
 * A "paragraph" is a maximal run of comment lines with identical indentation
 * and marker, none of them structural, at least one of them over the limit.
 */
export function reflow(text, limit = LIMIT) {
  const lines = text.split("\n");
  const out = [];
  let i = 0;
  let changed = 0;
  while (i < lines.length) {
    const head = parseComment(lines[i]);
    if (!head || head.text.trim() === "") {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    // Collect the run.
    const run = [];
    let j = i;
    while (j < lines.length) {
      const c = parseComment(lines[j]);
      if (!c) break;
      if (c.indent !== head.indent || c.marker !== head.marker) break;
      if (c.text.trim() === "") break;
      if (isStructural(c.text)) break;
      run.push(c.text.trim());
      j += 1;
    }
    const prefix = `${head.indent}${head.marker} `;
    const width = limit - prefix.length;
    const tooWide = lines
      .slice(i, j)
      .some((l) => l.replace(/\r$/, "").length > limit);
    // Nothing to do unless the run is actually over, every word fits, and the
    // prefix leaves room worth wrapping into.
    const wrappable =
      run.length > 0 &&
      tooWide &&
      width >= 24 &&
      run.every((t) => t.split(/\s+/).every((w) => w.length <= width));
    if (!wrappable) {
      for (let k = i; k < Math.max(j, i + 1); k += 1) out.push(lines[k]);
      i = Math.max(j, i + 1);
      continue;
    }
    for (const line of wrap(run.join(" ").split(/\s+/), width)) {
      out.push(`${prefix}${line}`);
    }
    changed += 1;
    i = j;
  }
  return { text: out.join("\n"), changed };
}

function trackedFiles() {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p));
}

function main(argv) {
  const check = argv.includes("--check");
  let files = 0;
  let paragraphs = 0;
  for (const path of trackedFiles()) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const { text, changed } = reflow(before);
    if (changed === 0 || text === before) continue;
    files += 1;
    paragraphs += changed;
    if (!check) writeFileSync(full, text);
  }
  console.log(
    `${check ? "would reflow" : "reflowed"} ${paragraphs} ` +
      `comment paragraph(s) in ${files} file(s)`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
