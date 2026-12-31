import assert from "node:assert/strict";
import test from "node:test";
import { functionReview } from "./function-review.mjs";

const block = (lines) => "{\n// detail\n" + "\n".repeat(lines - 3) + "}";
const nested = "if(a) for (;;) while(b) if(c) break;";

test("body lines include comments, blanks and braces", () => {
  const prefix = "// leading\nexport function render(\n  x: string,\n) ";
  assert.deepEqual(functionReview("view.ts", prefix + block(39)), []);
  for (const lines of [40, 100]) {
    const text = (prefix + block(lines)).replaceAll("\n", "\r\n");
    assert.deepEqual(functionReview("view.ts", text), [
      { name: "render", line: 2, lines, depth: 0 },
    ]);
  }
});

test("JSX tags and ternaries add no depth to expression bodies", () => {
  const text = [
    "const Card = React.memo(",
    "  () => (",
    "    <main><section><div><span>",
    ...Array(36).fill("      {active ? title : null}"),
    "    </span></div></section></main>",
    "  )",
    ");",
  ].join("\n");
  assert.deepEqual(functionReview("Card.tsx", text), [
    { name: "Card", line: 1, lines: 40, depth: 0 },
  ]);
});

test("else-if chains and try/catch/finally count once per level", () => {
  const text = `class Reader {
    read() {
      if (a) {} else if (b) {} else if (c) {
        try {} catch {
          switch (x) { case 1: work(); }
        } finally { finish(); }
      }
    }
  }`;
  assert.deepEqual(functionReview("reader.mjs", text), []);
  const deeper = text.replace("work();", "if (ready) work();");
  assert.deepEqual(functionReview("reader.mjs", deeper), [
    { name: "Reader.read", line: 2, lines: 7, depth: 4 },
  ]);
});

test("nested callbacks start at zero and keep their own maximum", () => {
  const text = `function collect() {
    if (enabled) for (const list of lists) {
      list.forEach(() => { if (a) while (b) work(); });
      list.map(() => { ${nested} });
    }
  }`;
  assert.deepEqual(functionReview("work.cjs", text), [
    { name: "collect.map callback", line: 4, lines: 1, depth: 4 },
  ]);
});

test("report each function once in source order across both limits", () => {
  const inner = block(40).replace("// detail", nested);
  const text = "function outer() {\n  const run = function() " + inner + "\n}";
  assert.deepEqual(functionReview("work.js", text), [
    { name: "outer", line: 1, lines: 42, depth: 0 },
    { name: "outer.run", line: 2, lines: 40, depth: 4 },
  ]);
});

test("JSX event callbacks retain the attribute name and position", () => {
  const text = `const Button = () => <button
    onClick={() => { ${nested} }}
  />;`;
  assert.deepEqual(functionReview("control.jsx", text), [
    { name: "Button.onClick", line: 2, lines: 1, depth: 4 },
  ]);
});

test("short code can reach four levels without braces or line breaks", () => {
  const text = "const run = () => { " + nested + " };";
  for (const ext of ["js", "jsx", "mts", "cts"])
    assert.deepEqual(functionReview("action." + ext, text), [
      { name: "run", line: 1, lines: 1, depth: 4 },
    ]);
  assert.deepEqual(functionReview("example.md", text), []);
  assert.deepEqual(functionReview("snippet.js", JSON.stringify(text)), []);
});
