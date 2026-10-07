#!/usr/bin/env node
// Split over-long STRING LITERALS so they fit in 80 columns, without changing
// one byte of what they contain.
//
// This is the pass the formatters cannot do. rustfmt and prettier both refuse
// to touch the inside of a literal — correctly, since they cannot know whether
// a newline matters — so after both have run at 80 the literals are most of
// what is left. In this repo that is prompt text, SQL, log lines and assertion
// messages: around 1300 lines.
//
// ## Why this is safe, mechanically rather than by inspection
//
// Each language gets the one construct that provably preserves content, and
// the script only ever splits AT AN EXISTING SPACE, so the pieces it emits
// concatenate back to the original string by construction:
//
//   Rust   `"a b"` -> `"a \` + newline + `b"`. A backslash before a newline
//          inside a string literal removes the newline AND all leading
//          whitespace on the next line, so the space has to sit before the
//          backslash — which is exactly where splitting at a space puts it.
//          Raw strings (`r"…"`, `r#"…"#`) have no escapes, so they are skipped.
//
//   TS     `"a b"` -> `"a " + "b"`. Adjacent-literal concatenation, which also
//          works for template literals without interpolation.
//
// Every candidate is verified before it is written: the script re-reads the
// pieces it produced, joins them, and compares to the literal it started from.
// A mismatch aborts rather than guesses — see `verifySplit`.
//
// ## What it refuses
//
// A literal with no space in the right place, one short enough that splitting
// cannot get the line under the limit, a raw string, an import specifier (not
// splittable at all), a `#[error]`-style attribute in TS, anything inside an
// interpolation, and any line holding more than one plausible candidate where
// the longest is still not enough. Those are reported and left for a human —
// `--report` lists them.
//
//   node scripts/split-strings.mjs --report   what it would do, and skip
//   node scripts/split-strings.mjs            rewrite in place

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LIMIT, isChecked } from "./line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every plain (non-raw, non-byte) double-quoted literal on a line.
 *
 * Deliberately a scanner and not a parser: it tracks escapes and skips `//`
 * comments and `r"`/`r#"`/`b"` prefixes, which is all that is needed to find a
 * literal's bounds on ONE line. Anything it is unsure about it declines to
 * report, and an unreported candidate is simply left alone.
 */
export function literalSpans(line, lang) {
  const spans = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    // A line comment ends the search; nothing after it is code.
    if (c === "/" && line[i + 1] === "/") break;
    if (lang === "rs" && c === "#" && line[i + 1] === "!") break;
    // Rust raw/byte string: skip the whole thing, it cannot take a backslash.
    if (
      lang === "rs" &&
      (c === "r" || c === "b") &&
      /[r#"]/.test(line[i + 1] ?? "")
    ) {
      const m = /^[rb]+(#*)"/.exec(line.slice(i));
      if (m) {
        const close = `"${m[1]}`;
        const end = line.indexOf(close, i + m[0].length);
        i = end === -1 ? line.length : end + close.length;
        continue;
      }
    }
    // A Rust char literal or lifetime is not a string.
    if (lang === "rs" && c === "'") {
      i += 1;
      continue;
    }
    const quote = lang === "rs" ? '"' : /["'`]/.test(c) ? c : null;
    if (c === quote) {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === quote) break;
        // An interpolation makes a template literal unsafe to split here.
        if (quote === "`" && line[j] === "$" && line[j + 1] === "{") {
          j = -1;
          break;
        }
        j += 1;
      }
      if (j > 0 && j < line.length) {
        spans.push({ open: i, close: j, quote, body: line.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
      // Unterminated on this line (a multi-line literal): stop, do not guess.
      break;
    }
    i += 1;
  }
  return spans;
}

/** Split `body` into pieces that each fit, cutting only at spaces. */
export function piecesFor(body, budgets) {
  const pieces = [];
  let rest = body;
  for (let n = 0; rest.length > 0; n += 1) {
    const budget = budgets(n, pieces.length);
    if (rest.length <= budget) {
      pieces.push(rest);
      break;
    }
    // The last space at or before the budget. `+ 1` keeps it on this piece,
    // which is what makes the join exact.
    const cut = rest.lastIndexOf(" ", budget);
    if (cut <= 0) return null;
    pieces.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
    if (n > 40) return null;
  }
  return pieces.length > 1 ? pieces : null;
}

/** The pieces must rebuild the original exactly, or nothing is written. */
export function verifySplit(body, pieces) {
  return pieces.join("") === body;
}

/**
 * One over-long line in, replacement lines out (or null to leave it).
 *
 * `indent` for the continuation is the original indentation plus four spaces
 * in Rust and two in TS, matching what each formatter does elsewhere.
 */
export function splitLine(line, lang, limit = LIMIT) {
  if (line.length <= limit) return null;
  const spans = literalSpans(line, lang);
  if (spans.length === 0) return null;
  // The longest candidate: splitting a short one cannot bring the line under.
  const span = spans.reduce((a, b) => (b.body.length > a.body.length ? b : a));
  if (!span.body.includes(" ")) return null;

  const baseIndent = /^\s*/.exec(line)[0];
  const prefix = line.slice(0, span.open + 1);
  const suffix = line.slice(span.close);
  if (prefix.length + 2 > limit) return null;

  if (lang === "rs") {
    const cont = `${baseIndent}     `;
    // First line: prefix + piece + "\". Later: indent + piece + "\".
    // Last: indent + piece + suffix.
    const budgets = (n) =>
      n === 0 ? limit - prefix.length - 1 : limit - cont.length - 1;
    const pieces = piecesFor(span.body, budgets);
    if (!pieces || !verifySplit(span.body, pieces)) return null;
    const last = pieces[pieces.length - 1];
    if (cont.length + last.length + suffix.length > limit) return null;
    const out = [`${prefix}${pieces[0]}\\`];
    for (const piece of pieces.slice(1, -1)) out.push(`${cont}${piece}\\`);
    out.push(`${cont}${last}${suffix}`);
    return out;
  }

  // TS/JS: adjacent-literal concatenation. Not valid in an import specifier,
  // and `+` inside a JSX attribute needs braces this script will not add.
  if (/^\s*(import|export)\b/.test(line) && /\bfrom\b/.test(line)) return null;
  if (/=["'`]/.test(line.slice(0, span.open + 1))) return null;
  // The literal's OWN quote, never a preferred one. Re-quoting a
  // single-quoted literal with `"` broke every one that contained a double
  // quote, and this repo has several: a CSS selector
  // (`'[role="textbox"]'`) and an HTML fixture (`'<div class="section">'`).
  // Prettier will normalise the quoting afterwards if it wants to, knowing
  // how to escape; this script does not and must not try.
  const q = span.quote;
  const cont = `${baseIndent}  `;
  const budgets = (n) =>
    (n === 0 ? limit - prefix.length : limit - cont.length - 1) - 4;
  const pieces = piecesFor(span.body, budgets);
  if (!pieces || !verifySplit(span.body, pieces)) return null;
  const out = [];
  pieces.forEach((piece, n) => {
    const open = n === 0 ? prefix : `${cont}${q}`;
    const isLast = n === pieces.length - 1;
    // `suffix` already STARTS with the original closing quote, so the last
    // piece must not add one. Adding it produced `"its text.""` across four
    // files, which typecheck caught and `out.some(l => l.length > limit)`
    // did not: a stray quote is one column, and these lines had one to spare.
    const close = isLast ? suffix : `${q} +`;
    out.push(`${open}${piece}${close}`);
  });
  if (out.some((l) => l.length > limit)) return null;
  return out;
}

export function splitText(text, lang, limit = LIMIT) {
  const lines = text.split("\n");
  const out = [];
  let split = 0;
  let refused = [];
  lines.forEach((line, i) => {
    const width = line.replace(/\r$/, "").length;
    if (width <= limit) {
      out.push(line);
      return;
    }
    const replacement = splitLine(line, lang, limit);
    if (replacement) {
      out.push(...replacement);
      split += 1;
    } else {
      out.push(line);
      refused.push({ line: i + 1, width });
    }
  });
  return { text: out.join("\n"), split, refused };
}

const LANG = {
  ".rs": "rs",
  ".ts": "ts",
  ".tsx": "ts",
  ".mjs": "ts",
  ".js": "ts",
};

function main(argv) {
  const report = argv.includes("--report");
  const only = argv.find((a) => a.startsWith("--ext="))?.slice(6);
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p) && LANG[extname(p)]);

  let split = 0;
  let refused = 0;
  let touched = 0;
  for (const path of files) {
    const ext = extname(path);
    if (only && ext !== only) continue;
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = splitText(before, LANG[ext]);
    split += res.split;
    refused += res.refused.length;
    if (res.split > 0 && res.text !== before) {
      touched += 1;
      if (!report) writeFileSync(full, res.text);
    }
  }
  console.log(
    `${report ? "would split" : "split"} ${split} literal(s) in ` +
      `${touched} file(s); ${refused} line(s) left for a human`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
