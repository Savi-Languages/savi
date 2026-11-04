import assert from "node:assert/strict";
import test from "node:test";

import { endOfRegex, skipRegex, startsRegex } from "./jsscan.mjs";

test("a slash after an operator or an opening bracket starts a regex", () => {
  for (const line of [
    "const re = /ab/;",
    "x.replace(/ab/, '')",
    "if (!/ab/.test(s))",
    "a ? /ab/ : /cd/",
    "[/ab/, /cd/]",
  ]) {
    assert.ok(startsRegex(line, line.indexOf("/")), line);
  }
});

test("a slash after a value divides", () => {
  assert.equal(startsRegex("const r = total / count;", 18), false);
  assert.equal(startsRegex("const r = arr[0] / 2;", 17), false);
  assert.equal(startsRegex("const r = f(x) / 2;", 15), false);
});

test("a slash after a keyword starts a regex", () => {
  const line = "return /ab/.test(s);";
  assert.ok(startsRegex(line, line.indexOf("/")));
});

test("a comment is not a regex", () => {
  assert.equal(startsRegex("// a note", 0), false);
  assert.equal(startsRegex("/* a block */", 0), false);
});

test("finds the end, flags included", () => {
  const line = "const re = /ab+c/gi;";
  const start = line.indexOf("/");
  assert.equal(line.slice(start, endOfRegex(line, start)), "/ab+c/gi");
});

test("a slash inside a character class is literal, not the end", () => {
  const line = "const re = /[a-z/]+/;";
  const start = line.indexOf("/");
  assert.equal(line.slice(start, endOfRegex(line, start)), "/[a-z/]+/");
});

test("an escaped slash is not the end", () => {
  const line = "const re = /a\\/b/;";
  const start = line.indexOf("/");
  assert.equal(line.slice(start, endOfRegex(line, start)), "/a\\/b/");
});

test("covers the literal that caused all this", () => {
  // `\\d{1,2}` holds a comma, and a wrapper that broke there produced
  // "Unterminated regular expression literal" in four places.
  const line =
    "  const m = /^(.*?)\\s*S\\s*(\\d{1,2})\\s*E\\s*(\\d{1,3})(.*)$/i.exec(t);";
  const start = line.indexOf("/");
  const end = endOfRegex(line, start);
  assert.ok(end > start);
  assert.ok(line.slice(start, end).endsWith("/i"));
  // Everything between is skipped, commas and braces and all.
  assert.ok(line.slice(start, end).includes("{1,2}"));
});

test("a regex holding quotes is skipped whole", () => {
  // The same trap for a string-literal scanner: `/[\"']/` has two quotes in
  // it and is not a string.
  const line = "const re = /[\"']+/;";
  const skipped = skipRegex(line, line.indexOf("/"));
  assert.equal(line.slice(skipped), ";");
});

test("an unterminated regex consumes the rest of the line", () => {
  // Carrying on would read the half-written pattern as code.
  const line = "const re = /ab[c";
  assert.equal(skipRegex(line, line.indexOf("/")), line.length);
});

test("returns null when there is no regex to skip", () => {
  assert.equal(skipRegex("const r = a / b;", 10), null);
});
