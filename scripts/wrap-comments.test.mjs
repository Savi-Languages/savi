// What this script must NOT do is the interesting half. The comments in this
// repo carry ASCII tables, banner rules, indented examples and numbered
// steps, and a reflow that treated those as prose would do more damage than
// the long lines ever did.

import assert from "node:assert/strict";
import test from "node:test";

import {
  isStructural,
  parseComment,
  parseOneLineBlock,
  reflow,
  wrap,
} from "./wrap-comments.mjs";

const w = (n) => "w".repeat(n);

test("recognises the markers this repo actually uses", () => {
  assert.deepEqual(parseComment("  // hi"), {
    indent: "  ",
    marker: "//",
    gap: " ",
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

test("keeps the gap, because `*  text` is this repo's JSDoc style", () => {
  // Folding the gap into the text made every two-space continuation look
  // INDENTED, so `isStructural` read it as a code sample and refused it.
  const two = parseComment(" *  through untouched");
  assert.equal(two.gap, "  ");
  assert.equal(two.text, "through untouched");
  // And a run only joins when the gap matches, so a sample indented under
  // the prose still breaks it.
  const src = [" *  one two", " *      an indented sample"].join("\n");
  assert.equal(reflow(src, 20).changed, 0);
});

test("sees a self-contained /** … */, which it used to miss entirely", () => {
  const b = parseOneLineBlock("  /** The daemon endpoint for one kind. */");
  assert.deepEqual(b, {
    indent: "  ",
    doc: true,
    text: "The daemon endpoint for one kind.",
  });
  assert.equal(parseOneLineBlock("  /* plain block */").doc, false);
  // Not one: an opener with no closer, and a closer with no opener.
  assert.equal(parseOneLineBlock("  /** opens only"), null);
  assert.equal(parseOneLineBlock("   */"), null);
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

test("turns a long one-line /** … */ into a three-line block", () => {
  const text =
    "A cloud copy whose audio md5 differs from the local one entirely, " +
    "which is the corruption case";
  const src = `  /** ${text} */`;
  assert.ok(src.length > 80);
  const { text: out, changed } = reflow(src, 80);
  assert.equal(changed, 1);
  const lines = out.split("\n");
  assert.equal(lines[0], "  /**");
  assert.equal(lines[lines.length - 1], "   */");
  for (const l of lines) assert.ok(l.length <= 80, l);
  // Every word survives, in order.
  const body = lines
    .slice(1, -1)
    .map((l) => l.replace(/^\s*\*\s?/, ""))
    .join(" ");
  assert.equal(body, text);
});

test("leaves a short one-line /** … */ exactly as it is", () => {
  const src = "  /** Short enough. */";
  assert.equal(reflow(src, 80).changed, 0);
});

test("re-emits the block closer on its own line, not as text", () => {
  // Leaving `*/` in the paragraph pushed it onto a line reading ` *  */`,
  // which compiles and looks like a mistake.
  const src = [
    "   /** The cast as of this turn.",
    "    *",
    `    *  ${"word ".repeat(16)}and a union needs no ordering. */`,
  ].join("\n");
  const { text, changed } = reflow(src, 80);
  assert.equal(changed, 1);
  const lines = text.split("\n");
  assert.equal(lines[lines.length - 1], "    */");
  assert.doesNotMatch(text, /\*\s+\*\/$/m);
  for (const l of lines) assert.ok(l.length <= 80, l);
});
