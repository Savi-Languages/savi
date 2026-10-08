// These are LLM prompts. The string the model receives must not change by one
// byte, so every case undoes the continuations and compares to the input —
// and the language rule it all rests on is pinned by a literal written out
// below, not by anything evaluated at runtime.

import assert from "node:assert/strict";
import test from "node:test";

import {
  rejoin,
  templateState,
  wrapLine,
  wrapOpeningLine,
  wrapText,
} from "./wrap-template-lines.mjs";

// The language semantics this whole script rests on, pinned with a literal
// written out here rather than built at runtime: `\` before a newline inside
// a template literal produces NOTHING, and the next line's indentation is
// kept — which is why the continuations must start at column 0.
const CONTINUED = `one short \
sentence, and no more`;
const INDENTED = `one short \
  sentence, and no more`;

test("knows when a line leaves a template literal open", () => {
  assert.equal(templateState("const s = `start").open, true);
  assert.equal(templateState("end`;", true).open, false);
  assert.equal(templateState("const s = `whole`;").open, false);
  // An ordinary literal cannot span lines, so it never leaves one open.
  assert.equal(templateState('const s = "plain";').open, false);
});

test("records interpolation holes, so a cut cannot land in one", () => {
  const { holes } = templateState("say ${input.targetLangName} now", true);
  // `${input.targetLangName}` is 23 characters, starting at 4.
  assert.deepEqual(holes, [[4, 27]]);
});

test("wraps a long prompt line to the same string", () => {
  const body =
    'Reply as JSON: {"narration": "<one short sentence in ' +
    '${input.narrationLangName}>", "speakers": ["<character id>", "..."], ' +
    '"focus": {}, "present": ["<character id>"]}';
  const out = wrapLine(body, 80, true);
  assert.ok(out, "should wrap");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(rejoin(out), body);
});

test("a continuation adds nothing, and an indented one adds spaces", () => {
  assert.equal(CONTINUED, "one short sentence, and no more");
  assert.equal(INDENTED, "one short   sentence, and no more");
});

test("never cuts inside an interpolation", () => {
  const body =
    "about them by name ${input.narrationLangName} and then a good deal " +
    "more text so that the line is comfortably over the limit";
  const out = wrapLine(body, 80, true);
  assert.ok(out);
  for (const l of out) {
    const opens = (l.match(/\$\{/g) ?? []).length;
    const closes = (l.match(/\}/g) ?? []).length;
    assert.equal(opens, closes, `split interpolation: ${l}`);
  }
  assert.equal(rejoin(out), body);
});

test("keeps the space before the backslash", () => {
  // `a \` + `b` is "a b"; `a\` + ` b` is "a b" too but only because the
  // continuation does NOT eat the next line's indent — so the space has to be
  // on the upper line for the column-0 continuation to be exact.
  const body = `start ${"word ".repeat(30)}end`;
  for (const l of wrapLine(body, 80, true).slice(0, -1)) {
    assert.ok(l.endsWith(" \\"), `must end "space backslash": ${l}`);
  }
});

test("leaves a line that already fits", () => {
  assert.equal(wrapLine("short enough", 80, true), null);
});

test("leaves a line with nothing to cut at", () => {
  assert.equal(wrapLine("x".repeat(200), 80, true), null);
});

test("only touches lines that START inside a literal", () => {
  // The opening line has code on it, and a continuation there would swallow
  // the assignment's own indentation.
  const text =
    `  const shape = \`Reply as JSON ` + `${"and more words ".repeat(6)}\`;`;
  const res = wrapText(text, 80);
  assert.equal(res.wrapped, 0);
  assert.equal(res.text, text);
});

test("a whole file round-trips, and nothing else moves", () => {
  const long = `"focus" — ${"one word from the register ".repeat(5)}done`;
  const text = ["const shape = `Reply as JSON", "", long, "`;"].join("\n");
  const res = wrapText(text, 80);
  assert.equal(res.wrapped, 1);
  for (const l of res.text.split("\n")) assert.ok(l.length <= 80, l);
  assert.equal(res.text.replace(/\\\n/g, ""), text);
});

// The opening line: `const s = `text…`. Its own indentation cannot be wrapped
// away, so the content moves to column 0 behind a continuation placed right
// after the backtick — which produces nothing, so no leading newline appears.
const LEADING = `\
Reply as JSON and nothing else`;

test("a continuation right after the backtick adds nothing", () => {
  assert.equal(LEADING, "Reply as JSON and nothing else");
});

test("wraps the line that opens a template literal", () => {
  const line =
    `  const shape = \`Reply as JSON: ` + `${"and more words ".repeat(6)}done`;
  assert.ok(line.length > 80);
  const out = wrapOpeningLine(line, 80);
  assert.ok(out, "should wrap");
  assert.match(out[0], /`\\$/);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(rejoin(out), line);
});

test("leaves an opening line whose literal closes on it", () => {
  const line = `  const s = \`${"x ".repeat(45)}\`;`;
  assert.equal(wrapOpeningLine(line, 80), null);
});

test("finds the backtick that is actually still open", () => {
  // A nested template inside an interpolation closes AFTER the outer one
  // opened, so the last backtick on the line is the wrong one.
  const line = 'detail: `${me ? (names[c] ?? `code ${c}`) : "x"}${';
  const st = templateState(line, false);
  assert.equal(st.open, true);
  assert.equal(line[st.openedAt], "`");
  assert.equal(st.openedAt, line.indexOf("`"));
  assert.notEqual(st.openedAt, line.lastIndexOf("`"));
});

test("refuses a nested-template line rather than split an expression", () => {
  const line =
    "              detail: `${me ? (names[me.code] ?? `code ${me.code}`) " +
    ': "unknown"}${';
  assert.ok(line.length > 80);
  const out = wrapOpeningLine(line, 80);
  // Either it declines, or whatever it returns rejoins exactly.
  if (out) assert.equal(rejoin(out), line);
  for (const l of out ?? [])
    assert.ok(!/`\\$/.test(l) || l.indexOf("`") === l.lastIndexOf("`"));
});
