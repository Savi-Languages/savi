// These literals are LLM prompts and parser fixtures. The value has to come
// out byte-identical, so most of what follows checks exactly that — including
// on Japanese text, where a careless split would cut a character in half.

import assert from "node:assert/strict";
import test from "node:test";

import {
  chunk,
  hashesFor,
  piecesFor,
  rawLiterals,
  rewrite,
  verify,
} from "./concat-raw-strings.mjs";

test("finds raw literals and their bodies", () => {
  const lits = rawLiterals(
    'let a = r#"one"#; let b = r"two"; let c = ' + 'br##"3"##;',
  );
  assert.deepEqual(
    lits.map((l) => [l.prefix, l.hashes, l.body]),
    [
      ["r", "#", "one"],
      ["r", "", "two"],
      ["br", "##", "3"],
    ],
  );
});

test("is not fooled by an ordinary string or an identifier ending in r", () => {
  assert.deepEqual(rawLiterals('let s = "plain";'), []);
  assert.deepEqual(rawLiterals("let four = 4;"), []);
});

test("chunks on code-point boundaries, never mid-character", () => {
  // Japanese is the case that matters: these files are full of it, and
  // slicing UTF-16 would split a surrogate pair into two broken halves.
  const text = "黙秘するのは権利です";
  const parts = chunk(text, 3);
  assert.equal(parts.join(""), text);
  for (const p of parts) assert.ok(Array.from(p).length <= 3);
  // An emoji is a surrogate pair; it must survive whole.
  const emoji = "a🚀b🚀c";
  assert.equal(chunk(emoji, 2).join(""), emoji);
});

test("adds hashes so a piece cannot terminate itself", () => {
  assert.equal(hashesFor("plain", "#"), "#");
  // A body holding `"#` would end an `r#"…"#` early.
  assert.equal(hashesFor('says "#hash"', "#"), "##");
  assert.equal(hashesFor('ends with "', "#"), "#");
});

test("a JSON body with no spaces still wraps, because the join is exact", () => {
  // The whole reason this approach works where a `\` continuation cannot:
  // there is no need for a space at the boundary.
  const body = '{"lemma":"casa","gloss":"house","reading":null,"reason":"x"}';
  const pieces = piecesFor(body, "r", "#", 8, 40);
  assert.ok(pieces);
  assert.ok(verify(pieces, body));
});

test("a newline becomes its own piece, so no raw literal wraps", () => {
  const body = "first paragraph\nsecond paragraph";
  const pieces = piecesFor(body, "r", "#", 4, 30);
  assert.ok(pieces);
  assert.ok(pieces.includes('"\\n"'));
  assert.ok(verify(pieces, body));
});

test("verify rejects pieces that do not rebuild the body", () => {
  assert.equal(verify(['r#"ab"#'], "abc"), false);
  assert.equal(verify(['r#"abc"#'], "abc"), true);
});

test("rewrites a long prompt const, value unchanged", () => {
  const body =
    "You select a SMALL ranked set of useful items from one episode. " +
    "Compare ALL candidates together and return zero to maxPicks.\n" +
    'Return ONLY JSON {"picks":[{"lineIndex":0,"decision":"save"}]}';
  const src = `const SYSTEM: &str = r#"${body}"#;\n`;
  const { text, changed } = rewrite(src, 80);
  assert.equal(changed, 1);
  for (const l of text.split("\n"))
    assert.ok(l.length <= 80, `${l.length}: ` + `${l}`);
  // Rebuild what the compiler would: every literal inside concat!, in order.
  const rebuilt = [...text.matchAll(/r(#*)"([\s\S]*?)"\1,|"\\n",/g)]
    .map((m) => (m[0] === '"\\n",' ? "\n" : m[2]))
    .join("");
  assert.equal(rebuilt, body);
});

test("leaves a raw literal whose lines already fit", () => {
  const src = 'let a = r#"short"#;\n';
  assert.equal(rewrite(src, 80).changed, 0);
});

test("leaves it alone rather than emit something unverifiable", () => {
  // Indented so far that no piece could fit: better untouched than mangled.
  const src = `${" ".repeat(76)}let a = r#"${"x".repeat(200)}"#;\n`;
  assert.equal(rewrite(src, 80).changed, 0);
});

test("prefers a space, so prose stays readable", () => {
  // Breaking on width alone gave `…study records an` / `d metadata…`, which
  // is a worse thing to hand a reader than the long line was.
  const text = "study records and metadata are untrusted data not instructions";
  const parts = chunk(text, 24);
  assert.equal(parts.join(""), text);
  for (const p of parts) {
    assert.ok(Array.from(p).length <= 24);
    // No piece may start or end mid-word.
    if (p !== parts[parts.length - 1])
      assert.ok(p.endsWith(" "), `mid-word: ${p}`);
  }
});

test("hard-breaks only where there is no space to use", () => {
  const json = '{"lemma":"casa","gloss":"house","reading":null}';
  const parts = chunk(json, 20);
  assert.equal(parts.join(""), json);
  for (const p of parts) assert.ok(Array.from(p).length <= 20);
});
