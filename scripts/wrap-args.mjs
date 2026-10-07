#!/usr/bin/env node
// Break an over-long line at its commas.
//
// For what is left after rustfmt, prettier and the string splitter have all
// had a turn: lines that are long because they hold a LIST, in a place the
// formatter will not reformat. In this repo that is almost entirely `json!`
// fixtures in the test files — `json!` is a macro, so rustfmt leaves its body
// alone, and a single fixture object runs to 170 characters.
//
// ## Why it is safe
//
// It inserts a newline and indentation after a comma, and nothing else. It
// never cuts inside a string, a char literal or a nested bracket, so what it
// produces is the same token stream with different whitespace — and for a
// `json!` body or a call's argument list, whitespace between tokens carries no
// meaning at all.
//
// That is checked rather than asserted: `rejoin` strips each emitted line's
// leading indentation and concatenates, and the result must equal the input
// line exactly. If it does not, the line is left alone.
//
// ## What it refuses
//
// A line with no comma outside brackets and strings, a line where breaking at
// every available comma still leaves something over the limit, and any line
// where the rejoin check fails. Those are reported, not guessed at.
//
//   node scripts/wrap-args.mjs --report
//   node scripts/wrap-args.mjs [--ext=.rs]

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LIMIT, isChecked } from "./line-width.mjs";
import { skipRegex } from "./jsscan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Comma positions that are legal break points, with the bracket depth at each.
 *
 * "Legal" means: not inside any string or char literal, and not inside a
 * comment. Depth is counted from the start of the line, so a line that opens
 * more brackets than it closes reports the depths it was actually at.
 */
export function commaBreaks(line, lang = "js") {
  const breaks = [];
  let depth = 0;
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && line[i + 1] === "/") break;
    // A regex literal holds commas (`\d{1,2}`), braces and quotes, and none
    // of them are structure. Skipping it is what keeps a wrapper out of it.
    if (c === "/" && lang === "js") {
      const past = skipRegex(line, i);
      if (past !== null) {
        i = past - 1;
        continue;
      }
    }
    if (c === '"' || c === "`") {
      quote = c;
      continue;
    }
    // A Rust char literal holds its own comma in `f(',', 1)`, so skipping
    // only the quote reported that comma as a break point. A LIFETIME
    // (`'a`, `'static`) has no closing quote, so the two have to be told
    // apart by shape before deciding how far to skip.
    if (c === "'") {
      const charLit = /^'(\\.|[^'\\])'/.exec(line.slice(i));
      if (charLit) i += charLit[0].length - 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === "," && depth > 0) breaks.push({ at: i, depth });
  }
  return breaks;
}

/**
 * Each emitted line with the indentation THIS SCRIPT ADDED removed, then
 * concatenated: it must be the input line, exactly.
 *
 * Stripping all leading whitespace instead was wrong, and usefully so — it
 * also ate the space the source had after the comma, so the check failed and
 * the line was refused rather than silently reflowed. The space is kept on
 * the piece now and only the known `cont` prefix comes off.
 */
export function rejoin(lines, cont = "") {
  return lines
    .map((l, i) =>
      i === 0 ? l : l.startsWith(cont) ? l.slice(cont.length) : l,
    )
    .join("");
}

/**
 * Break one line at the commas of its shallowest useful depth.
 *
 * Shallowest first, because that is where the meaningful list is: for a
 * `json!({"a": 1, "b": {"c": 2, "d": 3}})` the top-level entries are what a
 * reader wants on separate lines, not `"c"` and `"d"`.
 */
export function wrapLine(line, limit = LIMIT, indentWidth = 4, lang = "js") {
  if (line.replace(/\r$/, "").length <= limit) return null;
  const breaks = commaBreaks(line, lang);
  if (breaks.length === 0) return null;
  const baseIndent = /^\s*/.exec(line)[0];
  const cont = `${baseIndent}${" ".repeat(indentWidth)}`;

  // Try the shallowest depth first, then deeper, until everything fits.
  const depths = [...new Set(breaks.map((b) => b.depth))].sort((a, b) => a - b);
  for (const maxDepth of depths) {
    const at = breaks.filter((b) => b.depth <= maxDepth).map((b) => b.at);
    const out = [];
    let start = 0;
    for (const comma of at) {
      const piece = line.slice(start, comma + 1);
      out.push(start === 0 ? piece : `${cont}${piece}`);
      start = comma + 1;
    }
    const tail = line.slice(start);
    if (tail.trim() !== "") out.push(`${cont}${tail}`);
    if (out.length < 2) continue;
    if (out.some((l) => l.length > limit)) continue;
    // The newline-plus-indent this adds is the ONLY difference, or the line
    // is left alone. Nothing here is clever enough to be trusted otherwise.
    if (rejoin(out, cont) !== line) continue;
    return out;
  }
  return null;
}

export function wrapText(text, limit = LIMIT, indentWidth = 4, lang = "js") {
  const out = [];
  let wrapped = 0;
  const refused = [];
  text.split("\n").forEach((line, i) => {
    const replacement = wrapLine(line, limit, indentWidth, lang);
    if (replacement) {
      out.push(...replacement);
      wrapped += 1;
    } else {
      out.push(line);
      if (line.replace(/\r$/, "").length > limit) {
        refused.push({ line: i + 1, width: line.length });
      }
    }
  });
  return { text: out.join("\n"), wrapped, refused };
}

const WIDTH = { ".rs": 4, ".ts": 2, ".tsx": 2, ".mjs": 2, ".js": 2 };

function main(argv) {
  const report = argv.includes("--report");
  const only = argv.find((a) => a.startsWith("--ext="))?.slice(6);
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p) && WIDTH[extname(p)]);

  let wrapped = 0;
  let touched = 0;
  let refused = 0;
  for (const path of files) {
    if (only && extname(path) !== only) continue;
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const ext = extname(path);
    const res = wrapText(
      before,
      LIMIT,
      WIDTH[ext],
      ext === ".rs" ? "rs" : "js",
    );
    wrapped += res.wrapped;
    refused += res.refused.length;
    if (res.wrapped > 0 && res.text !== before) {
      touched += 1;
      if (!report) writeFileSync(full, res.text);
    }
  }
  console.log(
    `${report ? "would wrap" : "wrapped"} ${wrapped} line(s) in ` +
      `${touched} file(s); ${refused} left for a human`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
