#!/usr/bin/env node
// Wrap a long line INSIDE a multi-line TS template literal, exactly.
//
// The TypeScript half of what `concat-raw-strings.mjs` does for Rust. The
// prompts in lib/chat/prompt/ are template literals spanning many lines, and
// their paragraphs run to 500 characters. Those newlines are CONTENT, so the
// line cannot simply be reflowed.
//
// A template literal does take a line continuation, though — `\` before a
// newline produces nothing at all, verified rather than assumed:
//
//   `a b` === `a \
//   b`                is false (the indent is kept)
//   `a b` === `a \
//   b` with no indent is true
//
// So the continuation has to start at COLUMN 0, which in these files is where
// the prompt paragraphs already sit: the literal's content is flush left, and
// wrapping this way looks like the rest of the file rather than fighting it.
//
// The space goes before the backslash, as in Rust, which is what makes the
// result byte-identical.
//
// ## What it refuses
//
// A cut inside `${…}` (a syntax error), a line with no space to cut at, and
// anything it cannot verify: `rejoin` undoes the continuations it added and
// the result must equal the input line.
//
//   node scripts/format/wrap-template-lines.mjs --check
//   node scripts/format/wrap-template-lines.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Does this line leave a template literal open, and where do its `${…}`
 * holes fall?
 *
 * Only backticks are tracked: a `'` or `"` literal cannot span lines in the
 * first place, so one of those left open means the line is something this
 * script should not touch.
 */
export function templateState(line, open = false) {
  const holes = [];
  let inTemplate = open;
  // Where the literal that is still open at the end of the line began, or -1
  // if it began on an earlier line.
  let openedAt = -1;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (inTemplate) {
      if (c === "`") {
        inTemplate = false;
        openedAt = -1;
        continue;
      }
      if (c === "$" && line[i + 1] === "{") {
        let depth = 1;
        let j = i + 2;
        while (j < line.length && depth > 0) {
          if (line[j] === "{") depth += 1;
          else if (line[j] === "}") depth -= 1;
          j += 1;
        }
        holes.push([i, j]);
        i = j - 1;
      }
      continue;
    }
    if (c === "`") {
      inTemplate = true;
      openedAt = i;
    } else if (c === '"' || c === "'") {
      // Skip an ordinary literal whole; it cannot reach the next line.
      const q = c;
      let j = i + 1;
      while (j < line.length && line[j] !== q) {
        if (line[j] === "\\") j += 1;
        j += 1;
      }
      i = j;
    } else if (c === "/" && line[i + 1] === "/") break;
  }
  return { open: inTemplate, holes, openedAt };
}

/** Does a cut after `i` fall inside a backslash escape? */
export function splitsEscape(text, i) {
  if (text[i] === "\\") return true;
  let n = 0;
  for (let j = i - 1; j >= 0 && text[j] === "\\"; j -= 1) n += 1;
  return n % 2 === 1;
}

/**
 * Is this line plainly template TEXT, safe to break anywhere?
 *
 * It must not be inside a multi-line interpolation, which `templateState`
 * cannot see: it tracks `${…}` within one line only. A line whose own braces
 * balance, and which does not open with a closer, is text.
 */
export function isPlainText(line) {
  if (/^\s*[}\])]/.test(line)) return false;
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\") {
      i += 1;
      continue;
    }
    if (line[i] === "$" && line[i + 1] === "{") {
      depth += 1;
      i += 1;
    } else if (line[i] === "}") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/** Split a line that lies inside a template literal, with continuations. */
export function wrapLine(line, limit = LIMIT, entering = true) {
  const width = line.replace(/\r$/, "").length;
  if (width <= limit) return null;
  const { holes } = templateState(line, entering);
  const safe = (i) => !holes.some(([a, b]) => i >= a && i < b);

  const out = [];
  let rest = line;
  let budget = limit - 1; // room for the trailing backslash
  for (let guard = 0; rest.length > limit; guard += 1) {
    if (guard > 60) return null;
    let cut = rest.lastIndexOf(" ", budget - 1);
    // Offsets shift as pieces are taken; measure against the original.
    while (cut > 0 && !safe(line.length - rest.length + cut)) {
      cut = rest.lastIndexOf(" ", cut - 1);
    }
    if (cut <= 0) {
      // No space to cut at — markup and CJK, mostly. A hard break is still
      // EXACT here, because the continuation begins at column 0 and so
      // contributes nothing. But only on a line that is plainly TEXT:
      //
      //  - It must not sit inside a multi-line `${…}`. character.ts has one,
      //    and the break landed on the `}` that closed it — an expression
      //    position, where a backslash before a newline is a syntax error
      //    rather than a continuation. `templateState` only tracks
      //    interpolations within a line, so the honest test is that this
      //    line's own braces balance and it does not open with a closer.
      //  - It must not cut an ESCAPE in half. The same break split a `\n`
      //    into a backslash and an `n`, which changes the string too.
      if (!isPlainText(line)) return null;
      cut = budget - 1;
      while (
        cut > 0 &&
        (!safe(line.length - rest.length + cut) || splitsEscape(rest, cut))
      ) {
        cut -= 1;
      }
      if (cut <= 0) return null;
      out.push(`${rest.slice(0, cut + 1)}\\`);
      rest = rest.slice(cut + 1);
      continue;
    }
    out.push(`${rest.slice(0, cut + 1)}\\`);
    rest = rest.slice(cut + 1);
    budget = limit - 1;
  }
  out.push(rest);
  if (out.length < 2) return null;
  if (rejoin(out) !== line) return null;
  return out;
}

/**
 * An over-long line that OPENS a template literal: `const s = \`text…`.
 *
 * A continuation placed immediately after the backtick produces nothing, so
 * the content can start on the next line at column 0 without a leading
 * newline appearing in the string. That is what lets the opening line be
 * narrowed at all — its own indentation cannot be wrapped away.
 */
export function wrapOpeningLine(line, limit = LIMIT) {
  if (line.replace(/\r$/, "").length <= limit) return null;
  const { open, openedAt } = templateState(line, false);
  if (!open) return null;
  // NOT `lastIndexOf("`")`: in
  //   detail: `${me ? (names[c] ?? `code ${c}`) : "x"}${
  // the last backtick closes a NESTED template inside an interpolation, and
  // splitting there put a continuation in the middle of the expression.
  // PlayerView.tsx stopped compiling; typecheck caught it.
  const tick = openedAt;
  if (tick === -1) return null;
  const head = line.slice(0, tick + 1);
  const body = line.slice(tick + 1);
  if (head.length + 1 > limit || body.trim() === "") return null;
  const pieces = wrapLine(body, limit, true);
  const tail = pieces ?? [body];
  if (tail.some((l) => l.length > limit)) return null;
  const out = [`${head}\\`, ...tail];
  if (rejoin(out) !== line) return null;
  return out;
}

/** Undo the continuations: must give the input line back. */
export function rejoin(lines) {
  return lines.join("\n").replace(/\\\n/g, "");
}

export function wrapText(text, limit = LIMIT) {
  const out = [];
  let wrapped = 0;
  let open = false;
  for (const line of text.split("\n")) {
    const entering = open;
    ({ open } = templateState(line, open));
    // Only lines that START inside a literal: the opening line has code on
    // it, and its indentation would be captured by a continuation.
    const replacement = entering
      ? wrapLine(line, limit, entering)
      : wrapOpeningLine(line, limit);
    if (replacement) {
      out.push(...replacement);
      wrapped += 1;
    } else {
      out.push(line);
    }
  }
  return { text: out.join("\n"), wrapped };
}

function main(argv) {
  const check = argv.includes("--check");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (p) => p !== "" && isChecked(p) && [".ts", ".tsx"].includes(extname(p)),
    );

  let wrapped = 0;
  let touched = 0;
  for (const path of files) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = wrapText(before);
    if (res.wrapped === 0 || res.text === before) continue;
    wrapped += res.wrapped;
    touched += 1;
    if (!check) writeFileSync(full, res.text);
  }
  console.log(
    `${check ? "would wrap" : "wrapped"} ${wrapped} template line(s) in ` +
      `${touched} file(s)`,
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
