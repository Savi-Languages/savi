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
//   node scripts/format/split-strings.mjs --report   what it would do, and skip
//   node scripts/format/split-strings.mjs            rewrite in place

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";
import { skipRegex } from "./jsscan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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
    // A regex literal can hold quotes — `/["']/` has two — and is not a
    // string. Skipping it keeps those out of the candidate list.
    if (c === "/" && lang !== "rs") {
      const past = skipRegex(line, i);
      if (past !== null) {
        i = past;
        continue;
      }
    }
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
      // Interpolation ranges, as offsets into the literal's BODY.
      const holes = [];
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === quote) break;
        // An interpolation does not rule the literal out; it only rules out
        // cutting INSIDE it. Skip to its matching brace and carry on.
        if (quote === "`" && line[j] === "$" && line[j + 1] === "{") {
          let depth = 1;
          let k = j + 2;
          while (k < line.length && depth > 0) {
            if (line[k] === "{") depth += 1;
            else if (line[k] === "}") depth -= 1;
            k += 1;
          }
          if (depth !== 0) {
            j = -1;
            break;
          }
          holes.push([j - (i + 1), k - (i + 1)]);
          j = k;
          continue;
        }
        j += 1;
      }
      if (j > 0 && j < line.length) {
        spans.push({
          open: i,
          close: j,
          quote,
          body: line.slice(i + 1, j),
          holes,
        });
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
export function piecesFor(body, budgets, canCutAt = () => true) {
  const pieces = [];
  let rest = body;
  let consumed = 0;
  for (let n = 0; rest.length > 0; n += 1) {
    const budget = budgets(n, pieces.length);
    if (rest.length <= budget) {
      pieces.push(rest);
      break;
    }
    // The last space that leaves the piece within budget. `+ 1` below keeps
    // the space ON this piece, which is what makes the join exact — so the
    // cut has to be at `budget - 1` at the latest, not at `budget`. Searching
    // from `budget` returned pieces one character too long, and every line
    // built from one came out at exactly 81.
    // The last LEGAL space within budget. `canCutAt` is what keeps a cut out
    // of the middle of a `${…}`, where a break would be a syntax error.
    let cut = rest.lastIndexOf(" ", budget - 1);
    while (cut > 0 && !canCutAt(consumed + cut)) {
      cut = rest.lastIndexOf(" ", cut - 1);
    }
    if (cut <= 0) return null;
    pieces.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
    consumed += cut + 1;
    if (n > 60) return null;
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
  const isJsx = lang === "tsx";
  if (line.length <= limit) return null;
  const spans = literalSpans(line, lang === "tsx" ? "ts" : lang);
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
    // The suffix is whatever follows the literal — often a `.bind(…)` chain
    // rustfmt would happily break, except that rustfmt gives up on a
    // statement containing an element it cannot fit, and a 188-character SQL
    // literal is exactly that. So when the overflow is ENTIRELY the suffix,
    // emit the split anyway and let `cargo fmt` finish the job on the next
    // pass. Refuse only when the final PIECE itself will not fit, which no
    // amount of reformatting downstream could fix.
    if (cont.length + last.length > limit) return null;
    const out = [`${prefix}${pieces[0]}\\`];
    for (const piece of pieces.slice(1, -1)) out.push(`${cont}${piece}\\`);
    out.push(`${cont}${last}${suffix}`);
    return out;
  }

  // TS/JS: adjacent-literal concatenation. Never valid in an import
  // specifier, which is why those are declined outright.
  // `from` must appear in the CODE, before any quote — otherwise an
  // `export const RULE = \`… from …\`` is declined because its PROSE happens
  // to contain the word, which is what kept rules.ts at 240 columns.
  if (/^\s*(?:import|export)\b[^"'`]*\bfrom\b/.test(line)) return null;

  // A JSX attribute value needs braces before it can hold an expression:
  // `className="a " + "b"` is not valid, `className={"a " + "b"}` is. These
  // are the Tailwind class lists, which are the single largest group of
  // over-long lines left in the .tsx files.
  //
  // `attr=` with NO space is the tell. An assignment is written `x = "…"` in
  // this repo (prettier guarantees it), an object entry uses `:`, and a
  // default parameter likewise has spaces, so the no-space form is a JSX
  // attribute or nothing.
  const jsxAttr = /\w=$/.test(line.slice(0, span.open));
  if (jsxAttr && !isJsx) return null;
  // The literal's OWN quote, never a preferred one. Re-quoting a
  // single-quoted literal with `"` broke every one that contained a double
  // quote, and this repo has several: a CSS selector
  // (`'[role="textbox"]'`) and an HTML fixture (`'<div class="section">'`).
  // Prettier will normalise the quoting afterwards if it wants to, knowing
  // how to escape; this script does not and must not try.
  const q = span.quote;
  const cont = `${baseIndent}  `;
  const budgets = (n) =>
    jsxAttr
      ? limit - `${baseIndent}  `.length - 4
      : (n === 0 ? limit - prefix.length : limit - cont.length - 1) - 4;
  // A cut inside a `${…}` is a syntax error, so those ranges are off limits.
  const holes = span.holes ?? [];
  const canCutAt = (i) => !holes.some(([a, b]) => i >= a && i < b);
  const pieces = piecesFor(span.body, budgets, canCutAt);
  if (!pieces || !verifySplit(span.body, pieces)) return null;
  const out = [];
  // `className=` -> `className={` on its own line, then the pieces indented
  // inside, then a closing `}`. Prettier is left to settle the final shape.
  const attrPrefix = jsxAttr ? `${prefix.slice(0, -1)}{` : null;
  const inner = jsxAttr ? `${baseIndent}  ` : cont;
  pieces.forEach((piece, n) => {
    const open = jsxAttr ? `${inner}${q}` : n === 0 ? prefix : `${cont}${q}`;
    const isLast = n === pieces.length - 1;
    // `suffix` already STARTS with the original closing quote, so the last
    // piece must not add one. Adding it produced `"its text.""` across four
    // files, which typecheck caught and `out.some(l => l.length > limit)`
    // did not: a stray quote is one column, and these lines had one to spare.
    const close = isLast ? (jsxAttr ? q : suffix) : `${q} +`;
    out.push(`${open}${piece}${close}`);
  });
  if (jsxAttr) {
    // suffix still holds the original closing quote; everything after it
    // (`>`, `/>`, a space) belongs outside the braces.
    out.unshift(attrPrefix);
    out.push(`${baseIndent}}${suffix.slice(1)}`);
  }
  if (out.some((l) => l.length > limit)) return null;
  return out;
}

/**
 * Walk a Rust line and report what string state it LEAVES behind.
 *
 * Needed because the biggest group of over-long lines left in this repo is
 * multi-line SQL: literals written across several physical lines, which
 * `literalSpans` declines to touch because it only ever looks at one line and
 * cannot see where such a literal ends.
 *
 * Returns `"code"`, `"plain"` (inside a `"…"`), or a raw-string terminator
 * like `"#` (inside `r#"…"#`), which is what the next line must find to close.
 */
export function rustStateAfter(line, state = "code") {
  let i = 0;
  if (state !== "code") {
    if (state === "plain") {
      // A line that ends with a backslash continues the literal.
      i = 0;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === '"') return rustStateAfter(line.slice(i + 1), "code");
        i += 1;
      }
      return "plain";
    }
    const end = line.indexOf(state);
    if (end === -1) return state;
    return rustStateAfter(line.slice(end + state.length), "code");
  }
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "/" && line[i + 1] === "/") return "code";
    const raw = /^[rb]+(#*)"/.exec(line.slice(i));
    if (raw && /[rb]/.test(c)) {
      const close = `"${raw[1]}`;
      const end = line.indexOf(close, i + raw[0].length);
      if (end === -1) return close;
      i = end + close.length;
      continue;
    }
    if (c === "'") {
      i += 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === '"') break;
        j += 1;
      }
      if (j >= line.length) return "plain";
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return "code";
}

/**
 * Index of the quote that opens a plain literal this line never closes, or
 * -1. The third case: a multi-line SQL string's FIRST line, which is code up
 * to the quote and string from there on.
 */
export function unterminatedPlainOpen(line) {
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "/" && line[i + 1] === "/") return -1;
    const raw = /^[rb]+(#*)"/.exec(line.slice(i));
    if (raw && /[rb]/.test(c)) {
      const close = `"${raw[1]}`;
      const end = line.indexOf(close, i + raw[0].length);
      if (end === -1) return -1;
      i = end + close.length;
      continue;
    }
    if (c === "'") {
      i += 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === '"') break;
        j += 1;
      }
      if (j >= line.length) return i;
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Split an over-long line that sits INSIDE a plain Rust literal.
 *
 * The leading whitespace on such a line is part of the string, and the
 * backslash continuation removes the newline and the next line's indentation
 * — so cutting at a space and leaving the space on the upper piece preserves
 * the content exactly, the same argument as everywhere else here.
 */
export function splitInsideRustString(line, limit = LIMIT, bodyStart = 0) {
  if (line.length <= limit) return null;
  // Where the literal ends on this line, if it does. A trailing backslash is
  // an existing continuation and belongs to the suffix.
  let close = -1;
  for (let i = bodyStart; i < line.length; i += 1) {
    if (line[i] === "\\") {
      i += 1;
      continue;
    }
    if (line[i] === '"') {
      close = i;
      break;
    }
  }
  const endsWithContinuation = /\\$/.test(line);
  const bodyEnd =
    close === -1
      ? endsWithContinuation
        ? line.length - 1
        : line.length
      : close;
  const head = line.slice(0, bodyStart);
  const body = line.slice(bodyStart, bodyEnd);
  const suffix = line.slice(bodyEnd);
  if (!body.includes(" ")) return null;
  const indent = `${/^\s*/.exec(line)[0]} `;
  const budgets = (n) =>
    n === 0 ? limit - head.length - 1 : limit - indent.length - 1;
  const pieces = piecesFor(body, budgets);
  if (!pieces || !verifySplit(body, pieces)) return null;
  const last = pieces[pieces.length - 1];
  if (indent.length + last.length + suffix.length > limit) return null;
  const out = [`${head}${pieces[0]}\\`];
  for (const piece of pieces.slice(1, -1)) out.push(`${indent}${piece}\\`);
  out.push(`${indent}${last}${suffix}`);
  return out;
}

/**
 * Is a TS line left inside a multi-line template literal?
 *
 * The missing half of `rustStateAfter`. Cross-line literal state was
 * tracked for Rust and not for TS, so a line inside a multi-line template
 * reached the one-line scanner, which saw the `"` of a JSON key as a
 * delimiter and split it into `" + "`. Inside backticks that is TEXT: the
 * planner's prompt showed the model an example of the JSON to reply with,
 * and the example stopped being JSON. `scripts/format/template-integrity.mjs`
 * now guards the repo against the result; this stops producing it.
 *
 * `${…}` depth is tracked because a template can nest inside an
 * interpolation, which `planner.ts` does.
 */
export function tsStateAfter(line, state = "code") {
  let inTemplate = state === "template";
  let depth = state === "template" ? 0 : 0;
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line[i];
    if (!inTemplate) {
      if (c === "/" && line[i + 1] === "/") return "code";
      if (c === '"' || c === "'") {
        i++;
        while (i < n && line[i] !== c) i += line[i] === "\\" ? 2 : 1;
        i++;
        continue;
      }
      if (c === "`") {
        inTemplate = true;
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "$" && line[i + 1] === "{") {
      depth++;
      i += 2;
      continue;
    }
    if (depth > 0) {
      if (c === "}") depth--;
      i++;
      continue;
    }
    if (c === "`") {
      inTemplate = false;
      i++;
      continue;
    }
    i++;
  }
  return inTemplate ? "template" : "code";
}

export function splitText(text, lang, limit = LIMIT) {
  const lines = text.split("\n");
  const out = [];
  let split = 0;
  const refused = [];
  // Which literal, if any, the previous line left open. Rust tracks its
  // string kinds; TS tracks whether we are inside a template literal,
  // where a newline is content and `+` is not concatenation.
  let state = "code";
  lines.forEach((line, i) => {
    const entering = state;
    if (lang === "rs") state = rustStateAfter(line, state);
    else state = tsStateAfter(line, state);
    const width = line.replace(/\r$/, "").length;
    if (width <= limit) {
      out.push(line);
      return;
    }
    // Inside a plain literal the whole line is content, so the one-line
    // scanner is no use; inside a RAW one nothing can be done, since a
    // backslash there is just a backslash.
    let replacement = null;
    if (lang === "rs" && entering === "plain") {
      replacement = splitInsideRustString(line, limit);
    } else if (lang === "rs" && entering !== "code") {
      // A raw literal: a backslash in there is just a backslash.
      replacement = null;
    } else if (lang === "rs" && state === "plain") {
      // The line OPENS a multi-line literal: code up to the quote, string
      // from there on, so the body does not start at column zero.
      const open = unterminatedPlainOpen(line);
      replacement =
        open === -1 ? null : splitInsideRustString(line, limit, open + 1);
    } else if (
      lang !== "rs" &&
      (entering === "template" || state === "template")
    ) {
      // Inside, or opening, a multi-line template literal. Adjacent-literal
      // concatenation is the one thing that must NOT happen here, and the
      // content's own quotes make the one-line scanner unreliable besides.
      // `wrap-template-lines.mjs` handles these with a `\` continuation.
      replacement = null;
    } else {
      replacement = splitLine(line, lang, limit);
    }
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
  ".tsx": "tsx",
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

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
