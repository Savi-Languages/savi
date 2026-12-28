#!/usr/bin/env node
// Put braces round a long JSX string attribute, so prettier will break it.
//
// prettier keeps an element's opening tag on one line when it has a SINGLE
// attribute, however wide that makes it — measured, not assumed:
// `<div className="…">` at 85 columns comes back at 85. It is the same
// hugging behaviour as test calls, and the Tailwind class lists in this repo
// hit it constantly.
//
// Wrapping the value in braces makes it an expression container, and prettier
// then gives the attribute its own line and fits everything under 80. This
// script only adds the braces; prettier decides the shape.
//
// ## The one thing that makes this unsafe, and the guard for it
//
// A bare JSX attribute string is HTML, not JavaScript. `title="a&amp;b"` is
// decoded to `a&b`, and `className="a\nb"` is a literal backslash-n. Inside
// braces both change meaning: `{"a&amp;b"}` keeps the entity verbatim and
// `{"a\nb"}` becomes a real newline.
//
// So a value containing `&` or `\` is left alone. Tailwind class lists have
// neither, which is why this is worth doing at all.
//
//   node scripts/format/brace-jsx-attrs.mjs --check
//   node scripts/format/brace-jsx-attrs.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Index ranges on this line that sit INSIDE a string, plus the quote the line
 * leaves open.
 *
 * Carried state alone was not enough. The line that OPENS a template literal
 * starts as code, so `const html = \`<div class="reading">…` was still
 * rewritten — the attribute is inside the literal, but the LINE is not. What
 * matters is whether the match position is inside a string, which needs the
 * spans and not just a flag.
 */
export function stringRanges(line, entering = null) {
  const ranges = [];
  let quote = entering;
  let start = quote ? 0 : -1;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) {
        ranges.push([start, i]);
        quote = null;
      }
      continue;
    }
    if (c === "/" && line[i + 1] === "/") break;
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      start = i;
    }
  }
  if (quote) ranges.push([start, line.length]);
  return { ranges, quote };
}

const inside = (ranges, i) => ranges.some(([a, b]) => i > a && i < b);

/** `attr="value"` on a line, as `{ start, end, name, value }`, or null. */
export function stringAttr(line) {
  // The LONGEST such attribute: a line with several is best helped by
  // breaking the biggest one, and prettier re-lays the rest out anyway.
  let best = null;
  const re = /(?<![\w$])([A-Za-z_][\w-]*)="([^"]*)"/g;
  let m;
  while ((m = re.exec(line))) {
    // Must be inside a tag, not an `=` in prose or a nested string.
    if (!/[<\s]$/.test(line.slice(0, m.index)) && m.index !== 0) continue;
    if (!best || m[2].length > best.value.length) {
      best = {
        start: m.index,
        end: m.index + m[0].length,
        name: m[1],
        value: m[2],
      };
    }
  }
  return best;
}

/** HTML entities and backslashes change meaning inside braces. */
export function isSafeToBrace(value) {
  return !value.includes("&") && !value.includes("\\");
}

/** The rewritten line, or null to leave it alone. */
export function braceAttr(line, limit = LIMIT, entering = null) {
  if (line.replace(/\r$/, "").length <= limit) return null;
  // Already an expression, or a line that is not markup at all.
  if (!line.includes('="')) return null;
  const attr = stringAttr(line);
  if (!attr) return null;
  // Inside a string, this is HTML or data, not JSX.
  const { ranges } = stringRanges(line, entering);
  if (inside(ranges, attr.start)) return null;
  if (!isSafeToBrace(attr.value)) return null;
  // Nothing gained if the value alone cannot fit on its own line.
  const indent = /^\s*/.exec(line)[0].length;
  if (indent + 4 + attr.value.length + 2 > limit) return null;
  return (
    line.slice(0, attr.start) +
    `${attr.name}={"${attr.value}"}` +
    line.slice(attr.end)
  );
}

export function braceText(text, limit = LIMIT) {
  const out = [];
  let braced = 0;
  // Carried across lines, because `class="reading"` inside an HTML TEMPLATE
  // LITERAL is not JSX — bracing it produces markup whose class attribute is
  // literally `{"reading"}`. apps/web/qa/review.tsx holds exactly that: a
  // multi-line `const html = \`<div class="reading">…\`` for the review-card
  // preview, and six of its attributes were rewritten before I noticed.
  let quote = null;
  for (const line of text.split("\n")) {
    const enteringQuote = quote;
    ({ quote } = stringRanges(line, quote));
    const replacement = braceAttr(line, limit, enteringQuote);
    if (replacement) {
      out.push(replacement);
      braced += 1;
    } else {
      out.push(line);
    }
  }
  return { text: out.join("\n"), braced };
}

function main(argv) {
  const check = argv.includes("--check");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p) && extname(p) === ".tsx");

  let braced = 0;
  let touched = 0;
  for (const path of files) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = braceText(before);
    if (res.braced === 0 || res.text === before) continue;
    braced += res.braced;
    touched += 1;
    if (!check) writeFileSync(full, res.text);
  }
  console.log(
    `${check ? "would brace" : "braced"} ${braced} attribute(s) in ` +
      `${touched} file(s); prettier lays them out`,
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
