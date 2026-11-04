// The only thing that matters here is that a split string still SAYS the same
// thing. These literals are prompts, SQL and log lines; a dropped space in a
// prompt is a behaviour change no test in the repo would catch.
//
// So every case below asserts the rebuilt content, not just the widths.

import assert from "node:assert/strict";
import test from "node:test";

import {
  literalSpans,
  piecesFor,
  rustStateAfter,
  splitInsideRustString,
  splitLine,
  splitText,
  tsStateAfter,
  verifySplit,
} from "./split-strings.mjs";

/**
 * The invariant, stated as strongly as it can be: undoing the join points
 * must give back the ORIGINAL LINE, byte for byte.
 *
 * An earlier version of this file only extracted the quoted segments and
 * compared their concatenation, which passed happily while the script was
 * emitting `"its text.""` — a stray closing quote lives outside every
 * segment, so nothing looking only at segments can see it. Typecheck caught
 * that in four files; these helpers are what should have.
 */
function rustRejoin(lines) {
  // `\` + newline + the next line's indentation is removed by the compiler.
  return lines.join("\n").replace(/\\\n\s*/g, "");
}

function rustRejoin2(lines) {
  return lines.join("\n").replace(/\\\n\s*/g, "");
}

function tsRejoin(lines) {
  // `" +` + newline + indentation + `"` is the concatenation join point.
  return lines.join("\n").replace(/(["'`]) \+\n\s*\1/g, "");
}

test("finds a plain literal and its body", () => {
  const spans = literalSpans('foo("hello world");', "rs");
  assert.equal(spans.length, 1);
  assert.equal(spans[0].body, "hello world");
});

test("will not touch a Rust raw string, which has no escapes", () => {
  // A backslash in `r"…"` is a backslash, so continuation would corrupt it.
  assert.deepEqual(literalSpans('let q = r"a b c";', "rs"), []);
  assert.deepEqual(literalSpans('let q = r#"a "b" c"#;', "rs"), []);
});

test("sees into a template literal, and marks its interpolations", () => {
  // An interpolation does not rule the literal out; it rules out cutting
  // INSIDE it. The prompts in lib/chat/prompt/ are template literals with
  // interpolation and nothing else, so declining them outright left the
  // longest lines in the repo untouchable.
  const spans = literalSpans("const s = `a ${x} b`;", "ts");
  assert.equal(spans.length, 1);
  assert.equal(spans[0].body, "a ${x} b");
  // `${x}` sits at offsets 2..6 of the body.
  assert.deepEqual(spans[0].holes, [[2, 6]]);
});

test("never cuts inside an interpolation", () => {
  const body =
    `start ${"filler ".repeat(8)}\${a + b + c} tail ` +
    `${"more ".repeat(6)}end`;
  const line = `  const s = \`${body}\`;`;
  const out = splitLine(line, "ts", 80);
  assert.ok(out, "should be splittable");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  // No emitted line may hold half an interpolation.
  for (const l of out) {
    const opens = (l.match(/\$\{/g) ?? []).length;
    const closes = (l.match(/\}/g) ?? []).length;
    assert.equal(opens, closes, `unbalanced interpolation: ${l}`);
  }
  assert.equal(tsRejoin(out), line);
});

test("declines a template literal whose interpolation never closes", () => {
  assert.deepEqual(literalSpans("const s = `a ${x", "ts"), []);
});

test("ignores what is inside a line comment", () => {
  assert.deepEqual(literalSpans('let x = 1; // "not a literal"', "rs"), []);
});

test("cuts only at spaces, and the pieces rebuild the original", () => {
  const body = "alpha beta gamma delta";
  const pieces = piecesFor(body, () => 12);
  assert.ok(verifySplit(body, pieces));
  assert.deepEqual(pieces, ["alpha beta ", "gamma delta"]);
});

test("never returns a piece over budget, not even by one", () => {
  // Off by one here puts every line it builds at exactly 81 columns.
  for (let budget = 4; budget <= 40; budget += 1) {
    const pieces = piecesFor("ab cd ef gh ij kl mn op qr st", () => budget);
    if (!pieces) continue;
    for (const piece of pieces) {
      assert.ok(piece.length <= budget, `${piece.length} > ${budget}`);
    }
  }
});

test("refuses a body with no space to cut at", () => {
  assert.equal(
    piecesFor("x".repeat(200), () => 20),
    null,
  );
});

test("Rust: the continued literal still says the same thing", () => {
  const line = `    eprintln!("savi: ${"word ".repeat(18)}done");`;
  const out = splitLine(line, "rs", 80);
  assert.ok(out.length > 1);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(rustRejoin(out), line);
});

test("Rust: the space lands BEFORE the backslash, never after", () => {
  // The whole correctness argument. `"a \` + `b"` is "a b"; `"a\` + ` b"` is
  // "ab", because the continuation eats the next line's leading whitespace.
  const line = `    foo("${"ab ".repeat(30)}end");`;
  for (const l of splitLine(line, "rs", 80).slice(0, -1)) {
    assert.ok(
      l.endsWith(" \\"),
      `continuation must end "space backslash": ${l}`,
    );
  }
});

test("TS: the concatenation still says the same thing", () => {
  const body = `a long message ${"that goes on ".repeat(6)}and stops`;
  const line = `  const msg = "${body}";`;
  const out = splitLine(line, "ts", 80);
  assert.ok(out.length > 1);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(tsRejoin(out), line);
});

test("TS: keeps a single-quoted literal single-quoted", () => {
  // Re-quoting with `"` broke a CSS selector and an HTML fixture, both of
  // which hold double quotes of their own. Four files, caught by typecheck.
  const line =
    '  const sel = \'input, [role="textbox"], ' +
    '[contenteditable]:not([contenteditable="false"]), select, textarea\';';
  const out = splitLine(line, "ts", 80);
  assert.ok(out.length > 1);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(tsRejoin(out), line);
});

test("TS: leaves an import specifier alone, since it cannot be split", () => {
  const line = `import X from "../../../${"a/".repeat(40)}mod";`;
  assert.equal(splitLine(line, "ts", 80), null);
});

test("TS: leaves a JSX attribute alone, because .ts has no JSX", () => {
  const line = `      <div className="${"klass ".repeat(20)}end">`;
  assert.equal(splitLine(line, "ts", 80), null);
});

test("TSX: gives a JSX attribute the braces an expression needs", () => {
  // `className="a " + "b"` is not valid; `className={"a " + "b"}` is. The
  // Tailwind class lists are the largest group of long lines in the .tsx
  // files, and they cannot be split any other way.
  const line = `      <div className="${"klass ".repeat(20)}end">`;
  const out = splitLine(line, "tsx", 80);
  assert.ok(out, "a className should be splittable in tsx");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.match(out[0], /className=\{$/);
  assert.match(out[out.length - 1], /^\s*\}>$/);
  // The class list itself is untouched: join the pieces and it is the same.
  const classes = out
    .slice(1, -1)
    .map((l) => l.trim().replace(/^"|" \+$|"$/g, ""))
    .join("");
  assert.equal(classes, `${"klass ".repeat(20)}end`);
});

test("TSX: a self-closing tag keeps its slash outside the braces", () => {
  const line = `      <img className="${"k ".repeat(45)}end" />`;
  const out = splitLine(line, "tsx", 80);
  assert.ok(out);
  assert.match(out[out.length - 1], /^\s*\} \/>$/);
});

test("leaves a line that is already short enough", () => {
  assert.equal(splitLine('foo("hi");', "rs", 80), null);
});

test("refuses when splitting cannot get the line under the limit", () => {
  // The prefix alone is over: there is nothing a literal split can do.
  const line = `${" ".repeat(78)}foo("a b c");`;
  assert.equal(splitLine(line, "rs", 80), null);
});

test("reports what it refused, so nothing is silently skipped", () => {
  const text = [`let x = r"${"y".repeat(90)}";`, 'let y = "ok";'].join("\n");
  const res = splitText(text, "rs", 80);
  assert.equal(res.split, 0);
  assert.deepEqual(
    res.refused.map((r) => r.line),
    [1],
  );
});

test("a whole file round-trips every literal it touched", () => {
  const long =
    "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod";
  const text = [
    `    eprintln!("one ${long}");`,
    "    let k = 1;",
    `    eprintln!("two ${long}");`,
  ].join("\n");
  const res = splitText(text, "rs", 80);
  assert.equal(res.split, 2);
  for (const l of res.text.split("\n")) assert.ok(l.length <= 80);
  // Both literals survive intact.
  const joined = res.text.replace(/\\\n\s*/g, "");
  assert.ok(joined.includes(`"one ${long}"`));
  assert.ok(joined.includes(`"two ${long}"`));
});

// ── Multi-line literals ─────────────────────────────────────────────────────
//
// The largest group left after the one-line pass: SQL written across several
// physical lines. `literalSpans` cannot help there, because it only ever sees
// one line and so cannot tell an unterminated literal from a syntax error.

test("tracks which literal a line leaves open", () => {
  assert.equal(rustStateAfter('let x = "done";'), "code");
  assert.equal(rustStateAfter('let x = "SELECT a,'), "plain");
  assert.equal(rustStateAfter('     FROM t";', "plain"), "code");
  // A raw string carries its own terminator, however many hashes it has.
  assert.equal(rustStateAfter('let q = r#"SELECT a,'), '"#');
  assert.equal(rustStateAfter('  FROM t"#;', '"#'), "code");
  // An apostrophe in prose is not a char literal, and a comment is not code.
  assert.equal(rustStateAfter("// it's fine"), "code");
});

test("a literal closed and reopened on one line ends as open", () => {
  assert.equal(rustStateAfter('f("a", "b'), "plain");
});

test("splits a continuation line, preserving its leading space", () => {
  // The indentation on a continuation line is part of the STRING, and the
  // backslash eats the next line's indentation, so the content survives only
  // if the cut leaves the space on the upper piece.
  const line =
    `     FROM token_encounters WHERE user_id = $1 AND lang = $2 ` +
    `ORDER BY occurred_at_ms";`;
  const out = splitInsideRustString(line, 80);
  assert.ok(out.length > 1);
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(rustRejoin2(out), line);
});

test("leaves a raw multi-line literal entirely alone", () => {
  const text = [`let q = r#"SELECT ${"a, ".repeat(30)}`, `  FROM t"#;`].join(
    "\n",
  );
  const res = splitText(text, "rs", 80);
  assert.equal(res.split, 0);
});

test("a multi-line plain literal round-trips", () => {
  const text = [
    `        "SELECT id, lang, surface, reading, pos, source, context, ` +
      `gloss, dwell, hover,`,
    `         occurred_at_ms FROM token_encounters WHERE user_id = $1 AND ` +
      `lang = $2 ORDER BY seq",`,
  ].join("\n");
  const res = splitText(text, "rs", 80);
  assert.ok(res.split > 0);
  for (const l of res.text.split("\n")) assert.ok(l.length <= 80, l);
  // Undo the continuations and the original two lines come back.
  assert.equal(res.text.replace(/\\\n\s*/g, ""), text.replace(/\\\n\s*/g, ""));
});

test("an export whose PROSE says 'from' is not an import", () => {
  // The guard used to test the whole line, so a prompt containing the word
  // was treated as an `export … from …` and declined. rules.ts stayed at
  // 240 columns because of it.
  const line =
    "export const RULE = `Consequences are honest. A reply that comes " +
    "from the wrong character is the bug this rule exists to prevent.`;";
  assert.ok(line.length > 80);
  const out = splitLine(line, "ts", 80);
  assert.ok(out, "should split");
  for (const l of out) assert.ok(l.length <= 80, `${l.length}: ${l}`);
  assert.equal(tsRejoin(out), line);
});

test("a real import is still declined", () => {
  const line =
    `import { aVeryLongName } from ` + `"../../../${"a/".repeat(30)}mod";`;
  assert.equal(splitLine(line, "ts", 80), null);
});

// ── Template literals: the bug this tool shipped ────────────────────────

test("tsStateAfter: tracks a template across lines", () => {
  assert.equal(tsStateAfter("const s = `start"), "template");
  assert.equal(tsStateAfter("middle", "template"), "template");
  assert.equal(tsStateAfter("end`;", "template"), "code");
  assert.equal(tsStateAfter("const s = `one line`;"), "code");
});

test("tsStateAfter: a backtick in a quote or comment opens nothing", () => {
  assert.equal(tsStateAfter('const s = "a ` tick";'), "code");
  assert.equal(tsStateAfter("// a ` tick"), "code");
  assert.equal(tsStateAfter("const s = 'a ` tick';"), "code");
});

test("tsStateAfter: a nested template inside ${…} does not close it", () => {
  // `planner.ts` builds its task block from a ternary whose branches are
  // both templates. Counting the inner backticks as the outer one's close
  // would make every following line read as code.
  assert.equal(
    tsStateAfter("const s = `a ${x ? `inner` : `other`} b"),
    "template",
  );
});

test("refuses a line inside a multi-line template", () => {
  // THE REGRESSION. Splitting here produced `" + "` — which is text
  // inside backticks — and turned the planner's example JSON into
  // something that was not JSON. Content, silently changed, for several
  // commits. Now it is refused and left to wrap-template-lines.mjs.
  const src = [
    "const shape = `{",
    `  "goal": "<what YOU are trying to achieve, ${"x".repeat(60)}>",`,
    "}`;",
  ].join("\n");
  const res = splitText(src, "ts");
  assert.equal(res.split, 0);
  assert.equal(res.text, src);
  assert.equal(res.refused.length, 1);
  assert.equal(res.refused[0].line, 2);
});

test("refuses the line that OPENS a multi-line template too", () => {
  const src = [
    `const s = \`opening line ${"x".repeat(70)}`,
    "more content`;",
  ].join("\n");
  const res = splitText(src, "ts");
  assert.equal(res.split, 0);
  assert.equal(res.refused.length, 1);
});

test("still splits an ordinary over-long quoted string", () => {
  // The tool's actual job, unaffected: this is byte-identical.
  const src = `const s = "${"word ".repeat(20)}end";`;
  const res = splitText(src, "ts");
  assert.equal(res.split, 1);
  assert.ok(res.text.includes('" +'));
  assert.ok(res.text.split("\n").every((l) => l.length <= 80));
});
