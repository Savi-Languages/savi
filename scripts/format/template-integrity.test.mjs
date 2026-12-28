import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

import {
  CONCAT_IN_TEMPLATE,
  isChecked,
  offences,
  templateLiterals,
} from "./template-integrity.mjs";

test("finds the planner's actual corruption", () => {
  // Reduced from the real thing, which shipped on sv-10 for several
  // commits: the model was shown an example of the JSON to reply with, and
  // the example had `" +` in it.
  const src = [
    "const shape = `{",
    '  "goal": "<what YOU are trying to achieve, " +',
    '    "ONE sentence, at most 20 words>",',
    "}`;",
  ].join("\n");
  const found = offences(src);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 1);
});

test("a real concatenation outside a template is fine", () => {
  // This is what split-strings.mjs is FOR, and it is byte-identical.
  const src = [
    "export const RULE =",
    '  "Give ONE beat and then stop: a short line, an " +',
    '  "action, or both.";',
  ].join("\n");
  assert.deepEqual(offences(src), []);
});

test("a template wrapped the right way is fine", () => {
  // `\` before a newline produces nothing, so this IS byte-identical.
  const src = ["const s = `a long line that \\", "continues here`;"].join("\n");
  assert.deepEqual(offences(src), []);
});

test("an interpolation is elided, not parsed as code", () => {
  // `${a + "b"}` is an expression; the `+` in it is not prompt text.
  const src = 'const s = `x ${a + "b"} y`;';
  assert.deepEqual(offences(src), []);
  assert.deepEqual(
    templateLiterals(src).map((t) => t.text),
    ["x \u0000 y"],
  );
});

test("a nested template inside an interpolation is still scanned", () => {
  const src = [
    'const s = `outer ${cond ? `inner " +',
    '  "more` : ""} end`;',
  ].join("\n");
  // The inner template carries the signature and must be reported.
  assert.equal(offences(src).length, 1);
});

test("quotes and comments cannot open a template", () => {
  const quoted = 'const s = "a backtick ` in a string";';
  assert.deepEqual(templateLiterals(quoted), []);
  const commented = "// a backtick ` in a comment\nconst x = 1;";
  assert.deepEqual(templateLiterals(commented), []);
});

test("the signature needs the newline", () => {
  // `"a" + "b"` on ONE line inside a template is still wrong, but it is
  // not what the tool produced and not what this guard claims to find.
  assert.ok(CONCAT_IN_TEMPLATE.test('a " +\n  "b'));
  assert.ok(!CONCAT_IN_TEMPLATE.test('a " + "b'));
});

test("skips only its own two files", () => {
  assert.ok(!isChecked("scripts/format/template-integrity.mjs"));
  assert.ok(!isChecked("scripts/format/template-integrity.test.mjs"));
  assert.ok(isChecked("packages/ui/src/lib/chat/prompt/planner.ts"));
  assert.ok(!isChecked("docs/learning/chat-scenes.md"));
});

test("THE REPO: no template literal contains concatenation syntax", () => {
  const out = execFileSync("node", ["scripts/format/template-integrity.mjs"], {
    encoding: "utf8",
  });
  assert.match(out, /template integrity ok/);
});

test("sees templates after a regex that contains a quote", () => {
  // The scanner read the `"` inside `/["']/` as a string start and skipped
  // every template after it in the file.
  const src = "const q = /[\"'`]/g;\nconst t = `after the regex`;\n";
  assert.deepEqual(
    templateLiterals(src).map((t) => t.text),
    ["after the regex"],
  );
});

test("an apostrophe in JSX text is not a string", () => {
  const src = "const a = <p>You'll see</p>;\nconst t = `still found`;\n";
  assert.deepEqual(
    templateLiterals(src).map((t) => t.text),
    ["still found"],
  );
});

test("division is still division", () => {
  const src = "const r = a / b;\nconst t = `x / y`;\nconst s = (c) / 2;\n";
  assert.deepEqual(
    templateLiterals(src).map((t) => t.text),
    ["x / y"],
  );
});

test("catches a newline pushed into an inline JSON example", () => {
  // wrap-args.mjs broke the example object's comma list inside a template —
  // character.ts, correction.ts and debrief.ts — with no `+` to see.
  const src = 'const p = `Reply as JSON: {"say": "<line>",\n   "why": "<x>"}`;';
  assert.equal(
    offences(src)[0]?.kind,
    "newline pushed into an inline JSON example",
  );
});

test("a deliberately pretty-printed example is not an offence", () => {
  const src =
    'const p = `{\n  "title": "<t>",\n  "tags": ["a", "b"],\n' +
    '  "goal": "<g>"\n}`;';
  assert.deepEqual(offences(src), []);
});
