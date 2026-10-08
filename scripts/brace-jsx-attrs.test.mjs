// The guard is the whole point here: a bare JSX attribute string is HTML and
// a braced one is JavaScript, so entities and backslashes mean different
// things on either side of the change.

import assert from "node:assert/strict";
import test from "node:test";

import {
  braceAttr,
  braceText,
  isSafeToBrace,
  stringAttr,
} from "./brace-jsx-attrs.mjs";

const classes = (n) => Array.from({ length: n }, (_, i) => `c-${i}`).join(" ");

test("finds the attribute and its value", () => {
  const a = stringAttr('  <div className="flex gap-3">');
  assert.equal(a.name, "className");
  assert.equal(a.value, "flex gap-3");
});

test("picks the longest attribute when there are several", () => {
  const a = stringAttr('<img alt="x" className="a b c d e f g" id="y" />');
  assert.equal(a.name, "className");
});

test("an entity means something different inside braces", () => {
  // `title="a&amp;b"` is the string `a&b`; `title={"a&amp;b"}` is not.
  assert.equal(isSafeToBrace("a&amp;b"), false);
  assert.equal(isSafeToBrace("Jack &amp; Jill"), false);
  const line = `      <b title="Jack &amp; Jill ${classes(12)}">x</b>`;
  assert.ok(line.length > 80);
  assert.equal(braceAttr(line, 80), null);
});

test("a backslash means something different inside braces", () => {
  // `data-x="a\nb"` is a literal backslash-n; `{"a\nb"}` is a newline.
  assert.equal(isSafeToBrace("a\\nb"), false);
  const line = `      <b data-x="a\\nb ${classes(14)}">x</b>`;
  assert.ok(line.length > 80);
  assert.equal(braceAttr(line, 80), null);
});

test("braces a long Tailwind class list, value untouched", () => {
  const value = `flex flex-col gap-3 ${classes(10)}`;
  const line = `        <div className="${value}">`;
  assert.ok(line.length > 80);
  const out = braceAttr(line, 80);
  assert.ok(out);
  assert.ok(out.includes(`className={"${value}"}`));
  // Exactly the original line plus two braces.
  assert.equal(out.replace('={"', '="').replace('"}', '"'), line);
});

test("leaves a line that already fits", () => {
  assert.equal(braceAttr('  <div className="flex">x</div>', 80), null);
});

test("leaves an attribute already in braces", () => {
  const line = `      <div className={cx("a", "${classes(14)}")}>`;
  assert.ok(line.length > 80);
  assert.equal(braceAttr(line, 80), null);
});

test("refuses when the value could not fit on its own line either", () => {
  const line = `          <div className="${classes(40)}">`;
  assert.equal(braceAttr(line, 80), null);
});

test("counts what it changed and leaves the rest alone", () => {
  // Over 80 as written, but its value still fits once braced.
  const long = `  <div className="flex ${classes(14)}">`;
  const text = ["<p>", long, '  <b className="x">y</b>', "</p>"].join("\n");
  assert.ok(long.length > 80, `fixture must be over: ${long.length}`);
  const res = braceText(text, 80);
  assert.equal(res.braced, 1);
  assert.ok(res.text.includes('<b className="x">'));
});

test("leaves HTML inside a template literal alone", () => {
  // `class="x"` in a template literal is HTML, not JSX. Bracing it gives the
  // element a class attribute reading `{"x"}` — which is what happened to
  // apps/web/qa/review.tsx, in six places, before this guard existed.
  const text = [
    'const html = `<div class="reading">x</div>',
    `<div class="section"><div ` +
      `class="section-title">${classes(14)}</div></div>`,
    '<p class="end">y</p>`;',
  ].join("\n");
  const res = braceText(text, 80);
  assert.equal(res.braced, 0, "HTML in a string is not JSX");
  assert.equal(res.text, text);
});

test("still braces real JSX after a template literal has closed", () => {
  const text = [
    'const html = `<div class="a">x</div>`;',
    `  <div className="flex ${classes(14)}">`,
  ].join("\n");
  const res = braceText(text, 80);
  assert.equal(res.braced, 1);
  assert.ok(res.text.includes('className={"flex'));
});

test("leaves the line that OPENS a template literal alone", () => {
  // Carried state is not enough: this line starts as CODE and the attribute
  // is inside the literal it opens. It was rewritten twice before the fix —
  // once with no guard, once with a guard that only looked at carried state.
  const line =
    'const html = `<div class="reading">x</div><div class="pitch">y</div>' +
    `<p class="${classes(6)}">z</p>`;
  assert.ok(line.length > 80);
  assert.equal(braceAttr(line, 80), null);
  const res = braceText(line, 80);
  assert.equal(res.braced, 0);
  assert.equal(res.text, line);
});

test("braces a JSX attribute that follows a closed string on the same line", () => {
  const line = `  <div title={t} className="flex ${classes(13)}">`;
  assert.ok(line.length > 80);
  const out = braceAttr(line, 80);
  assert.ok(out, "the className is real JSX here");
  assert.ok(out.includes('className={"flex'));
});
