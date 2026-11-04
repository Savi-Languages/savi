// The name must survive character for character. It is documentation, and a
// test called something subtly different from what its author wrote is worse
// than a long line.

import assert from "node:assert/strict";
import test from "node:test";

import { cutPoint, splitTestName, testName } from "./wrap-test-names.mjs";

/** Pull the literals back out and concatenate them, as the engine would. */
function nameOf(line) {
  const inner = /\((.*),\s*(?:async\s*)?\(/.exec(line)[1];
  return (inner.match(/(["'`])(?:\\.|(?!\1).)*\1/g) ?? [])
    .map((s) => s.slice(1, -1))
    .join("");
}

const long =
  "defers the verified-delete while the player still has the episode open";

test("recognises the call forms this repo uses", () => {
  for (const callee of ["it", "test", "describe", "it.skip", "describe.each"]) {
    const line = `  ${callee}("a name", async () => {`;
    assert.ok(testName(line), callee);
  }
});

test("is not a test call", () => {
  assert.equal(testName("  expect(x).toBe(1);"), null);
  assert.equal(testName('  omit("a", 1);'), null);
});

test("leaves an interpolated name alone", () => {
  // prettier is not hugging it either, so there is nothing to defeat.
  const line =
    `  it(\`a \${kind} name that is quite long indeed truly\`, ` +
    `async () => {`;
  assert.equal(testName(line), null);
});

test("leaves a name that spans lines alone", () => {
  assert.equal(testName('  it("unterminated on this line'), null);
});

test("splits a long name, and the name is unchanged", () => {
  const line = `  it("${long}", async () => {`;
  assert.ok(line.length > 80);
  const out = splitTestName(line, 80);
  assert.ok(out, "should split");
  assert.equal(nameOf(out), long);
  // Two literals now, which is what stops prettier hugging the call.
  assert.match(out, /" \+ "/);
});

test("keeps the space on the first piece, so nothing is lost", () => {
  const out = splitTestName(`  it("${long}", async () => {`, 80);
  const [first, second] = out
    .match(/"(?:\\.|[^"])*"/g)
    .map((s) => s.slice(1, -1));
  assert.ok(
    first.endsWith(" "),
    `first piece should end with a space: ${first}`,
  );
  assert.equal(first + second, long);
});

test("prefers a comma as the break, so the wrap reads deliberate", () => {
  const body =
    "is zero when the incoming spans add nothing, the duplicate case";
  const cut = cutPoint(body);
  assert.equal(body[cut - 1], ",");
});

test("falls back to the middle when there is no comma", () => {
  const body = "aa bb cc dd ee ff";
  const cut = cutPoint(body);
  assert.equal(body[cut], " ");
  assert.ok(Math.abs(cut - body.length / 2) <= 3);
});

test("leaves a name with no space, which cannot be split", () => {
  const line = `  it("${"x".repeat(90)}", async () => {`;
  assert.equal(splitTestName(line, 80), null);
});

test("leaves a line that already fits", () => {
  assert.equal(splitTestName('  it("short", async () => {', 80), null);
});

test("keeps a single-quoted name single-quoted", () => {
  const line = `  it('${long}', async () => {`;
  const out = splitTestName(line, 80);
  assert.ok(out);
  assert.match(out, /' \+ '/);
  assert.equal(nameOf(out), long);
});
