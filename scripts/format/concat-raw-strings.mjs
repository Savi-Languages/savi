#!/usr/bin/env node
// Wrap an over-long Rust RAW string without changing one byte of it.
//
// Raw strings were the last category left over, and the reason is that they
// have no escapes: `r#"…"#` cannot take a `\` line continuation, so the only
// way to narrow a line inside one looked like inserting a real newline — a
// change to the content. For the LLM prompts in watch_selection.rs and
// watch_discovery.rs (up to 1385 characters on one line) that meant editing a
// prompt to satisfy a formatter, which is the wrong way round.
//
// `concat!` settles it. It joins string literals at compile time, it accepts
// raw literals, and it produces the same `&'static str` — so the literal
// becomes several literals, one per line, and the value is unchanged. Because
// the join is exact, the split can fall ANYWHERE: no need for a space at the
// boundary, which is what makes it work on space-free JSON fixtures and URLs
// too.
//
// A newline in the original (a raw string spanning lines) is emitted as its
// own `"\n"` piece rather than left inside a raw one, so every emitted line
// is a complete literal and none of them wraps.
//
// ## How it is known to be safe
//
// Mechanically, not by reading: the script reassembles the pieces it is about
// to write and refuses unless they equal the original content byte for byte
// (`verify`). It also refuses if any piece would contain its own terminator,
// and splits only on code-point boundaries so a surrogate pair cannot be cut
// in half — these files are full of Japanese.
//
//   node scripts/format/concat-raw-strings.mjs --report
//   node scripts/format/concat-raw-strings.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every `r"…"` / `r#"…"#` / `br##"…"##` literal, with its bounds. */
export function rawLiterals(src) {
  const out = [];
  const pat = /\b(b?r)(#*)"/g;
  let m;
  while ((m = pat.exec(src))) {
    const close = `"${m[2]}`;
    const end = src.indexOf(close, m.index + m[0].length);
    if (end === -1) break;
    out.push({
      start: m.index,
      end: end + close.length,
      prefix: m[1],
      hashes: m[2],
      body: src.slice(m.index + m[0].length, end),
    });
    pat.lastIndex = end + close.length;
  }
  return out;
}

/**
 * Split into chunks of at most `width` CODE POINTS, preferring a space.
 *
 * The join is exact either way, so a hard break anywhere would be CORRECT —
 * and unreadable. Breaking the discovery prompt on width alone produced
 * `r#"…study records an"#, r#"d metadata…"#`, which is a worse thing to hand
 * a reader than the long line was. So: cut at the last space that fits, with
 * the space kept on the upper piece, and fall back to a hard break only where
 * there is no space to use — space-free JSON fixtures, mostly, and Japanese.
 *
 * Never mid-character: these files are full of Japanese, and slicing UTF-16
 * would split a surrogate pair into two broken halves.
 */
export function chunk(text, width) {
  const out = [];
  let points = Array.from(text);
  while (points.length > width) {
    let cut = -1;
    for (let i = Math.min(width, points.length) - 1; i >= 0; i -= 1) {
      if (points[i] === " ") {
        cut = i;
        break;
      }
    }
    const take = cut > 0 ? cut + 1 : width;
    out.push(points.slice(0, take).join(""));
    points = points.slice(take);
  }
  if (points.length > 0 || out.length === 0) out.push(points.join(""));
  return out;
}

/** Hashes needed so `body` cannot terminate its own literal. */
export function hashesFor(body, atLeast) {
  let need = atLeast.length;
  // A literal ends at `"` followed by exactly its hashes, so the body may not
  // contain `"` followed by that many `#`.
  for (const m of body.matchAll(/"(#*)/g)) {
    need = Math.max(need, m[1].length + 1);
  }
  return "#".repeat(need);
}

/** The pieces, as source text, for one raw literal's body. */
export function piecesFor(body, prefix, hashes, indent, limit = LIMIT) {
  const pieces = [];
  // Room for `<indent>r#"` + content + `"#,`
  const overhead = prefix.length + hashes.length * 2 + 3 + 1;
  const width = limit - indent - overhead;
  if (width < 16) return null;
  const paragraphs = body.split("\n");
  paragraphs.forEach((para, i) => {
    if (para !== "") {
      for (const part of chunk(para, width)) {
        const h = hashesFor(part, hashes);
        const pad = prefix.length + h.length * 2 + 3 + 1;
        // A piece needing extra hashes may no longer fit; re-chunk it.
        if (indent + pad + Array.from(part).length > limit) {
          const h2 = (x) => hashesFor(x, hashes);
          for (const small of chunk(part, limit - indent - pad)) {
            pieces.push(`${prefix}${h2(small)}"${small}"${h2(small)}`);
          }
        } else {
          pieces.push(`${prefix}${h}"${part}"${h}`);
        }
      }
    }
    // The newline between paragraphs, as its own ordinary literal.
    if (i < paragraphs.length - 1) pieces.push('"\\n"');
  });
  return pieces.length > 0 ? pieces : null;
}

/** Reassemble what the pieces will mean, to compare with the original. */
export function verify(pieces, body) {
  let out = "";
  for (const piece of pieces) {
    if (piece === '"\\n"') {
      out += "\n";
      continue;
    }
    const m = /^b?r(#*)"([\s\S]*)"\1$/.exec(piece);
    if (!m) return false;
    out += m[2];
  }
  return out === body;
}

export function rewrite(src, limit = LIMIT) {
  const lines = src.split("\n");
  const offset = [0];
  for (const l of lines) offset.push(offset[offset.length - 1] + l.length + 1);
  const lineOf = (i) => {
    let lo = 0;
    let hi = offset.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (offset[mid] <= i) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  let out = src;
  let changed = 0;
  // Back to front, so earlier offsets stay valid.
  for (const lit of rawLiterals(src).reverse()) {
    const first = lineOf(lit.start);
    const last = lineOf(lit.end - 1);
    const spans = lines.slice(first, last + 1);
    if (!spans.some((l) => l.length > limit)) continue;
    const indent = /^\s*/.exec(lines[first])[0].length + 4;
    const pieces = piecesFor(lit.body, lit.prefix, lit.hashes, indent, limit);
    if (!pieces || !verify(pieces, lit.body)) continue;
    const pad = " ".repeat(indent);
    const body = pieces.map((p) => `${pad}${p},`).join("\n");
    const close = " ".repeat(indent - 4);
    const expr = `concat!(\n${body}\n${close})`;
    out = out.slice(0, lit.start) + expr + out.slice(lit.end);
    changed += 1;
  }
  return { text: out, changed };
}

function main(argv) {
  const report = argv.includes("--report");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p) && extname(p) === ".rs");

  let changed = 0;
  let touched = 0;
  for (const path of files) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = rewrite(before);
    if (res.changed === 0 || res.text === before) continue;
    changed += res.changed;
    touched += 1;
    if (!report) writeFileSync(full, res.text);
  }
  console.log(
    `${report ? "would rewrite" : "rewrote"} ${changed} raw literal(s) in ` +
      `${touched} file(s) as concat!`,
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
