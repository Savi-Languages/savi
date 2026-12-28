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
//   node scripts/format/wrap-args.mjs --report
//   node scripts/format/wrap-args.mjs [--ext=.rs]

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";
import { skipRegex } from "./jsscan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Comma positions that are legal break points, with the bracket depth at each.
 *
 * "Legal" means: not inside any string or char literal, and not inside a
 * comment. Depth is counted from the start of the line, so a line that opens
 * more brackets than it closes reports the depths it was actually at.
 */
export function commaBreaks(
  line,
  lang = "js",
  baseDepth = 0,
  wantDepth = false,
  baseQuote = null,
) {
  const breaks = [];
  let depth = baseDepth;
  // Carried IN, because a Rust string literal can span lines and this scanner
  // used to start every line as code. An SRT fixture inside one
  // (`"1\n00:00:01,000 --> …"`) therefore offered the comma in a TIMESTAMP as
  // a break point, and breaking there made the parser reject the cue. The
  // savi-core suite caught it; nothing else would have.
  let quote = baseQuote;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      // A raw string's terminator is `"` plus its hashes, and a backslash in
      // there is just a backslash — so it is matched as a whole, not escaped.
      if (quote.length > 1) {
        const end = line.indexOf(quote, i);
        if (end === -1) break;
        i = end + quote.length - 1;
        quote = null;
        continue;
      }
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
    // `r"…"`, `r#"…"#`, `br#"…"#`: the terminator carries the hash count.
    const raw = /^[br]*(#*)"/.exec(line.slice(i));
    if (lang === "rs" && raw && /[br]/.test(c) && raw[0].endsWith('"')) {
      quote = `"${raw[1]}`;
      const after = i + raw[0].length;
      const end = line.indexOf(quote, after);
      if (end === -1) {
        i = line.length;
        continue;
      }
      i = end + quote.length - 1;
      quote = null;
      continue;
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
  return wantDepth ? { depth, quote } : breaks;
}

/**
 * Bracket depth after this line, for the next one to start from.
 *
 * Needed because a `json!` fixture spans several physical lines, and a
 * CONTINUATION line's commas look like depth 0 to a scanner that starts
 * counting at the left margin — so they were rejected as break points, which
 * is why 51 lines in tests/api.rs survived every pass.
 */
export function depthAfter(line, lang = "js", baseDepth = 0, quote = null) {
  return commaBreaks(line, lang, baseDepth, true, quote);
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
 * Is this line within the limit once its trailing comment is removed?
 *
 * Only a trailing one counts: a line that is ALL comment is the comment
 * wrapper's job, and a line whose code is over on its own needs real
 * breaking.
 */
export function onlyCommentIsOver(line, limit = LIMIT, lang = "js") {
  const at = trailingCommentAt(line, lang);
  if (at === -1) return false;
  return line.slice(0, at).trimEnd().length <= limit;
}

/** Index where a trailing `//` comment starts, or -1. */
export function trailingCommentAt(line, lang = "js") {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    // `r"…"`, `r#"…"#`, `br#"…"#`: the terminator carries the hash count.
    const raw = /^[br]*(#*)"/.exec(line.slice(i));
    if (lang === "rs" && raw && /[br]/.test(c) && raw[0].endsWith('"')) {
      quote = `"${raw[1]}`;
      const after = i + raw[0].length;
      const end = line.indexOf(quote, after);
      if (end === -1) {
        i = line.length;
        continue;
      }
      i = end + quote.length - 1;
      quote = null;
      continue;
    }
    if (c === '"' || c === "`") {
      quote = c;
      continue;
    }
    if (c === "'") {
      const charLit = /^'(\\.|[^'\\])'/.exec(line.slice(i));
      if (charLit) i += charLit[0].length - 1;
      continue;
    }
    // A block comment is not code, and a `//` inside one is not a comment
    // marker: `/** … (e.g. https://api.savi.app). */` read the URL's `//` as a
    // trailing comment, and move-trailing-comments split the JSDoc there,
    // leaving an unclosed `/**` that swallowed the next three declarations.
    if (c === "/" && line[i + 1] === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) return -1; // the rest of the line is comment
      i = end + 1;
      continue;
    }
    if (c === "/" && line[i + 1] === "/") {
      // Not a trailing comment if there is no code in front of it.
      return line.slice(0, i).trim() === "" ? -1 : i;
    }
  }
  return -1;
}

/**
 * Break one line at the commas of its shallowest useful depth.
 *
 * Shallowest first, because that is where the meaningful list is: for a
 * `json!({"a": 1, "b": {"c": 2, "d": 3}})` the top-level entries are what a
 * reader wants on separate lines, not `"c"` and `"d"`.
 *
 * The container's own brackets go on their own lines, and that is not
 * cosmetic. rustfmt leaves a macro body alone when it is written that way —
 * opening brace, one entry per line, closing brace — and reflows it back onto
 * one line when it is not, which silently undid an entire pass of this script
 * the first time (869 lines over 80, then `cargo fmt`, then 884 again).
 */
export function wrapLine(
  line,
  limit = LIMIT,
  indentWidth = 4,
  lang = "js",
  baseDepth = 0,
) {
  if (line.replace(/\r$/, "").length <= limit) return null;
  const breaks = commaBreaks(line, lang, baseDepth);
  if (breaks.length === 0) return null;
  // A line that is only over because of a TRAILING COMMENT is not this
  // script's problem, and breaking its argument list does not fix it:
  // rustfmt sees code that fits, rejoins it, and the comment is over again.
  // `move-trailing-comments.mjs` is what handles these.
  if (onlyCommentIsOver(line, limit, lang)) return null;
  const baseIndent = /^\s*/.exec(line)[0];
  const cont = `${baseIndent}${" ".repeat(indentWidth)}`;

  const depths = [...new Set(breaks.map((b) => b.depth))].sort((a, b) => a - b);
  for (const maxDepth of depths) {
    const at = breaks.filter((b) => b.depth <= maxDepth).map((b) => b.at);
    const container = containerAt(line, maxDepth, at[0], lang, baseDepth);
    // Step back over the spaces before the closer. Cutting at `close - 1`
    // left `jwt: &jwt ` with a trailing space, and rustfmt refuses to format
    // a file at all once one of those exists ("left behind trailing
    // whitespace"). The spaces move to the START of the closing line, where
    // they are indistinguishable from indentation and rustfmt tidies them.
    let beforeClose = container ? container.close - 1 : -1;
    while (beforeClose > 0 && line[beforeClose] === " ") beforeClose -= 1;
    const cuts = container ? [container.open, ...at, beforeClose] : [...at];
    const out = [];
    let start = 0;
    for (const cut of [...new Set(cuts)].sort((a, b) => a - b)) {
      if (cut < start) continue;
      const piece = line.slice(start, cut + 1);
      if (piece === "") continue;
      out.push(start === 0 ? piece : `${cont}${piece}`);
      start = cut + 1;
    }
    const tail = line.slice(start);
    // The closer and whatever follows it return to the OUTER indentation,
    // which is what makes the shape rustfmt-stable.
    if (tail.trim() !== "") out.push(`${baseIndent}${tail}`);
    if (out.length < 2) continue;
    if (out.some((l) => l.length > limit)) continue;
    // The newline-plus-indent this adds is the ONLY difference, or the line
    // is left alone. Nothing here is clever enough to be trusted otherwise.
    if (rejoinMixed(out, cont, baseIndent) !== line) continue;
    return out;
  }
  return null;
}

/**
 * The bracket pair whose entries sit at `depth`, if the first break is inside
 * one. `open` is the index of the opening bracket, `close` of its match.
 */
export function containerAt(
  line,
  depth,
  firstBreak,
  lang = "js",
  baseDepth = 0,
) {
  let d = baseDepth;
  let quote = null;
  let open = -1;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && line[i + 1] === "/") break;
    if (c === "/" && lang === "js") {
      const past = skipRegex(line, i);
      if (past !== null) {
        i = past - 1;
        continue;
      }
    }
    // `r"…"`, `r#"…"#`, `br#"…"#`: the terminator carries the hash count.
    const raw = /^[br]*(#*)"/.exec(line.slice(i));
    if (lang === "rs" && raw && /[br]/.test(c) && raw[0].endsWith('"')) {
      quote = `"${raw[1]}`;
      const after = i + raw[0].length;
      const end = line.indexOf(quote, after);
      if (end === -1) {
        i = line.length;
        continue;
      }
      i = end + quote.length - 1;
      quote = null;
      continue;
    }
    if (c === '"' || c === "`") {
      quote = c;
      continue;
    }
    if (c === "'") {
      const charLit = /^'(\\.|[^'\\])'/.exec(line.slice(i));
      if (charLit) i += charLit[0].length - 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      d += 1;
      if (d === depth && i < firstBreak) open = i;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (d === depth && open !== -1) return { open, close: i };
      d -= 1;
    }
  }
  return null;
}

/** As `rejoin`, but the closing line is at the OUTER indentation. */
export function rejoinMixed(lines, cont, baseIndent) {
  return lines
    .map((l, i) => {
      if (i === 0) return l;
      if (l.startsWith(cont)) return l.slice(cont.length);
      if (l.startsWith(baseIndent)) return l.slice(baseIndent.length);
      return l;
    })
    .join("");
}

export function wrapText(text, limit = LIMIT, indentWidth = 4, lang = "js") {
  const out = [];
  let wrapped = 0;
  const refused = [];
  let depth = 0;
  let quote = null;
  text.split("\n").forEach((line, i) => {
    const entering = depth;
    const enteringQuote = quote;
    ({ depth, quote } = depthAfter(line, lang, depth, quote));
    // A line that STARTS inside a string literal is content, not structure.
    const replacement = enteringQuote
      ? null
      : wrapLine(line, limit, indentWidth, lang, entering);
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

/**
 * Rust only, and that is a finding rather than a limitation.
 *
 * prettier is a full formatter: it decides argument layout itself, so a line
 * still over 80 after prettier is one prettier has already concluded it
 * cannot improve — and breaking it here just gets rejoined on the next
 * `--write`. Measured: 205 lines wrapped, prettier undid all 205, total
 * unchanged at 811, three rounds running.
 *
 * rustfmt is different only because it leaves MACRO BODIES alone, which is
 * where Rust's unbreakable lines live (`json!` fixtures). Everywhere rustfmt
 * does own the layout, this script has nothing to add there either.
 */
const WIDTH = { ".rs": 4 };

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

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
