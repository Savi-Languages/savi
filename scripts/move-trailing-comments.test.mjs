// Moving a comment cannot change behaviour, but it can change which line a
// reader thinks it is about. So most of these pin the refusals.

import assert from "node:assert/strict";
import test from "node:test";

import { moveComment, moveText } from "./move-trailing-comments.mjs";

const pad = (n) => "x".repeat(n);

test("moves the comment above, keeping the indentation", () => {
  const line =
    `    send(&app, post("/v2/events", r)).await; // first time: ` + `stores 1`;
  const long =
    `    ${pad(40)}(); // and then the comment pushes it over ` + `the edge`;
  assert.ok(long.length > 80);
  assert.deepEqual(moveComment(long, 80), [
    "    // and then the comment pushes it over the edge",
    `    ${pad(40)}();`,
  ]);
  // The short one is left alone: nothing to fix.
  assert.equal(moveComment(line, 80), null);
});

test("leaves a line that is over on its own merits", () => {
  // Moving the comment would not bring the code under, so this is a
  // different pass's problem and claiming it would hide that.
  const line = `    f(${pad(90)}); // note`;
  assert.equal(moveComment(line, 80), null);
});

test("leaves a doc comment, which documents what FOLLOWS it", () => {
  const line = `    let x = 1; /// ${pad(70)}`;
  assert.equal(moveComment(line, 80), null);
  const inner = `    let x = 1; //! ${pad(70)}`;
  assert.equal(moveComment(inner, 80), null);
});

test("leaves a comment on a line that opens a block", () => {
  // `fn f() { // why` is about the block, not about `fn f() {`.
  const line = `    if cond { // ${pad(70)}`;
  assert.equal(moveComment(line, 80), null);
});

test("leaves a comment that would not fit above either", () => {
  const line = `    f(); // ${pad(80)}`;
  assert.equal(moveComment(line, 80), null);
});

test("is not fooled by a slash inside a string", () => {
  // `"http://x"` is not a comment, and treating it as one would truncate the
  // string and leave the rest of the line as prose.
  const line = `    let u = "http://example.com/${pad(50)}";`;
  assert.equal(moveComment(line, 80), null);
});

test("is not fooled by a line that is ALL comment", () => {
  // The comment wrapper owns those; there is no code to move it above.
  const line = `    // ${pad(90)}`;
  assert.equal(moveComment(line, 80), null);
});

test("moves nothing in a file that needs nothing", () => {
  const text = "let a = 1; // ok\nlet b = 2;\n";
  assert.equal(moveText(text, 80).moved, 0);
});

test("counts what it moved and leaves the rest in place", () => {
  const over = `    ${pad(40)}(); // a comment long enough to push it over 80`;
  const text = ["fn f() {", over, "    let b = 2;", "}"].join("\n");
  const res = moveText(text, 80);
  assert.equal(res.moved, 1);
  const lines = res.text.split("\n");
  assert.equal(lines.length, 5);
  assert.match(lines[1], /^ {4}\/\/ a comment/);
  assert.equal(lines[2], `    ${pad(40)}();`);
  for (const l of lines) assert.ok(l.length <= 80, l);
});

test("leaves a URL inside a block comment alone", () => {
  // The bug: `//` in `https://` read as a trailing comment, the JSDoc split
  // there, and the unclosed `/**` swallowed three declarations.
  const line =
    "  /** Cloud API base URL the web client points at (e.g. " +
    "https://api.savi.app). */";
  assert.equal(moveComment(line, 80), null);
  const inner =
    "   *  continuation of a long comment mentioning https://example.com/path";
  assert.equal(moveComment(inner, 80), null);
});

test("still moves a real trailing comment after a closed block comment", () => {
  const line =
    "  let x = /* inline */ compute(alpha, beta); // the reason this is here";
  assert.deepEqual(moveComment(line, 60), [
    "  // the reason this is here",
    "  let x = /* inline */ compute(alpha, beta);",
  ]);
});
