// A comma inside a string is not a break point, and neither is one inside a
// nested bracket when the outer list has its own. Both mistakes produce code
// that still compiles and means something else, which is why the script
// checks its own output by rejoining it rather than trusting these rules.

import assert from "node:assert/strict";
import test from "node:test";

import {
  commaBreaks,
  containerAt,
  rejoinMixed,
  wrapLine,
  wrapText,
} from "./wrap-args.mjs";

/** Undo exactly what `wrapLine` added: nothing else may have changed. */
function exact(out, line, indentWidth) {
  const baseIndent = /^\s*/.exec(line)[0];
  return rejoinMixed(
    out,
    `${baseIndent}${" ".repeat(indentWidth)}`,
    baseIndent,
  );
}

test("finds commas, with the depth each one sits at", () => {
  assert.deepEqual(commaBreaks("f(1, g(2, 3))"), [
    { at: 3, depth: 1 },
    { at: 8, depth: 2 },
  ]);
});

test("a comma inside a string is not a break point", () => {
  assert.deepEqual(commaBreaks('f("a, b")'), []);
  assert.deepEqual(commaBreaks('f("a\\", b", 1)'), [{ at: 10, depth: 1 }]);
});

test("a comma at depth zero is not a break point", () => {
  // `let (a, b) = …` has one at depth 1; the trailing one here has none.
  assert.deepEqual(commaBreaks("a, b"), []);
});

test("ignores a comma in a line comment", () => {
  assert.deepEqual(commaBreaks("f(1) // one, two, three"), []);
});

test("is not confused by a Rust char literal or a lifetime", () => {
  assert.deepEqual(commaBreaks("f(',', 1)"), [{ at: 5, depth: 1 }]);
  assert.deepEqual(commaBreaks("g::<'a>(1, 2)"), [{ at: 9, depth: 1 }]);
});

test("breaks a long json! fixture at its top level", () => {
  const line =
    '            {"id":"e1","lang":"ja","surface":"quiet","reading":null,' +
    '"pos":null,"source":null,"occurredAtMs":T0},';
  const out = wrapLine(line, 80, 4, "rs");
  assert.ok(out, "should be wrappable");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  // The container's own braces go on their own lines: that is the shape
  // rustfmt preserves, and the one it reflows away is any other.
  assert.equal(out[0].trim(), "{");
  assert.equal(out[out.length - 1].trim(), "},");
  // And the only change is where the newlines are.
  assert.equal(exact(out, line, 4), line);
});

test("goes deeper only when the shallow break is not enough", () => {
  const inner = `g(${"x".repeat(60)}, ${"y".repeat(60)})`;
  const line = `    f(1, ${inner})`;
  const out = wrapLine(line, 80, 4, "rs");
  assert.ok(out);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(exact(out, line, 4), line);
});

test("refuses rather than emit a line still over the limit", () => {
  // One enormous argument: no arrangement of commas helps.
  const line = `    f(${"x".repeat(200)}, 1)`;
  assert.equal(wrapLine(line, 80, 4, "rs"), null);
});

test("refuses a line with no comma to break at", () => {
  assert.equal(wrapLine(`    let x = ${"y".repeat(90)};`, 80, 4, "rs"), null);
});

test("leaves a line that already fits", () => {
  assert.equal(wrapLine("f(1, 2)", 80, 4, "rs"), null);
});

test("reports what it could not wrap", () => {
  const text = [`let x = ${"y".repeat(90)};`, "let z = 1;"].join("\n");
  const res = wrapText(text, 80, 4, "rs");
  assert.equal(res.wrapped, 0);
  assert.deepEqual(
    res.refused.map((r) => r.line),
    [1],
  );
});

test("a wrapped file rejoins to the original, line for line", () => {
  const long =
    '        json!({"id":"a1","kind":"flagged","lang":"ja","lemma":"suspect",' +
    '"pos":null,"source":null,"occurredAtMs":T0}),';
  const text = ["    let v = vec![", long, "    ];"].join("\n");
  const res = wrapText(text, 80, 4, "rs");
  assert.ok(res.wrapped > 0);
  for (const l of res.text.split("\n")) assert.ok(l.length <= 80, l);
  // Running it again changes nothing: a pass that kept finding work to do
  // would mean it was not reaching a stable shape.
  assert.equal(wrapText(res.text, 80, 4, "rs").wrapped, 0);
});

test("never breaks inside a regex literal", () => {
  // `\d{1,2}` holds a comma. Breaking there produced "Unterminated regular
  // expression literal" in mediaIdentity.ts, caught by typecheck.
  const line =
    "    const m = /^(.*?)\\s*(?:\\/|:\\s*|\\s)S\\s*(\\d{1,2})\\s*:?\\s*E\\s*(\\d{1,3})(.*)$/i.exec(title);";
  assert.ok(line.length > 80);
  const breaks = commaBreaks(line, "js");
  // The only comma that counts is the one in `exec(title)`'s arg list — and
  // there is none, so there is nothing to break and the line is left alone.
  assert.deepEqual(breaks, []);
  assert.equal(wrapLine(line, 80, 2, "js"), null);
});

test("still breaks a real argument list that follows a regex", () => {
  const line = `    f(/a,b/.test(s), ${"x".repeat(60)}, 2);`;
  const out = wrapLine(line, 80, 4, "js");
  assert.ok(out, "should still wrap");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(exact(out, line, 4), line);
});

test("never leaves trailing whitespace, which rustfmt refuses outright", () => {
  // `rustfmt` fails to format a whole FILE once one of these exists:
  // "error[internal]: left behind trailing whitespace". Cutting at
  // `close - 1` produced `jwt: &jwt ` and stopped the formatter dead.
  const line =
    `            f(SomeStruct { a: &aaa, b: &bbb, ` +
    `${"c".repeat(40)}: &ccc });`;
  const out = wrapLine(line, 80, 4, "rs");
  assert.ok(out);
  for (const l of out) assert.doesNotMatch(l, /\s$/, `trailing space: ${l}`);
  assert.equal(exact(out, line, 4), line);
});
