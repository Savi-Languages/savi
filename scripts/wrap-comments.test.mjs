// What this script must NOT do is the interesting half. The comments in this
// repo carry ASCII tables, banner rules, indented examples and numbered
// steps, and a reflow that treated those as prose would do more damage than
// the long lines ever did.

import assert from "node:assert/strict";
import test from "node:test";

import { isStructural, parseComment, reflow, wrap } from "./wrap-comments.mjs";

const w = (n) => "w".repeat(n);

test("recognises the markers this repo actually uses", () => {
  assert.deepEqual(parseComment("  // hi"), {
    indent: "  ",
    marker: "//",
    text: "hi",
  });
  assert.equal(parseComment("/// doc").marker, "///");
  assert.equal(parseComment("//! module").marker, "//!");
  assert.equal(parseComment("# shell").marker, "#");
  assert.equal(parseComment(" * block").marker, "*");
});

test("is not fooled by code, shebangs or a block close", () => {
  assert.equal(parseComment("const x = 1;"), null);
  assert.equal(parseComment("#!/usr/bin/env node"), null);
  assert.equal(parseComment(" */"), null);
  // A trailing comment belongs to the code on its line, and shortening it
  // means moving it, which is a layout judgement rather than a width one.
  assert.equal(parseComment("foo(); // why"), null);
});

test("leaves structure alone", () => {
  assert.ok(isStructural("| field | what it holds |"));
  assert.ok(isStructural("- a bullet"));
  assert.ok(isStructural("1. a step"));
  assert.ok(isStructural("══ CAUSE: the account ══"));
  assert.ok(isStructural("----------------"));
  assert.ok(isStructural("  an indented example"));
  assert.ok(isStructural("```rust"));
  assert.equal(isStructural("ordinary prose"), false);
  // A blank comment line is a paragraph break, not structure.
  assert.equal(isStructural(""), false);
});

test("wraps without ever breaking a word", () => {
  assert.deepEqual(wrap(["aaa", "bbb", "ccc"], 7), ["aaa bbb", "ccc"]);
  assert.deepEqual(wrap([w(20)], 5), [w(20)]);
});

test("reflows a long prose paragraph", () => {
  const src = `// ${w(70)} ${w(60)}\n`;
  const { text, changed } = reflow(src, 80);
  assert.equal(changed, 1);
  for (const line of text.split("\n")) assert.ok(line.length <= 80);
  // The words survive, in order.
  assert.equal(
    text
      .replace(/\/\/ ?/g, "")
      .split(/\s+/)
      .join(" ")
      .trim(),
    `${w(70)} ${w(60)}`,
  );
});

test("joins a run before re-wrapping it, so the paragraph reads right", () => {
  const src = ["// one two", `// three ${w(75)}`].join("\n");
  const { text } = reflow(src, 80);
  assert.ok(text.startsWith("// one two three"));
});

test("stops the run at a table, leaving the table untouched", () => {
  const long = `// ${w(85)}`;
  const src = [long, "// | a | b |", "// | 1 | 2 |"].join("\n");
  const { text } = reflow(src, 80);
  const lines = text.split("\n");
  assert.equal(lines[lines.length - 2], "// | a | b |");
  assert.equal(lines[lines.length - 1], "// | 1 | 2 |");
});

test("does not touch a paragraph that already fits", () => {
  const src = "// short enough\n// also short\n";
  assert.equal(reflow(src, 80).changed, 0);
});

test("gives up rather than mangle an unbreakable word", () => {
  // A URL or a long path cannot be wrapped, and a reflow that moved the
  // surrounding words around it would churn the file for nothing.
  const src = `// see https://example.com/${w(90)}`;
  assert.equal(reflow(src, 80).changed, 0);
});

test("gives up when the marker leaves no useful room", () => {
  const src = `${" ".repeat(60)}// ${w(40)}`;
  assert.equal(reflow(src, 80).changed, 0);
});

test("keeps indentation and marker exactly", () => {
  const src = `    /// ${w(50)} ${w(40)}`;
  const { text } = reflow(src, 80);
  for (const line of text.split("\n")) assert.ok(line.startsWith("    /// "));
});
