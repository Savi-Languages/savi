import assert from "node:assert/strict";
import test from "node:test";
import { audit } from "./changes.mjs";
import { codeLines, language, LIMIT, violation } from "./code-lines.mjs";
import { scanLength } from "./lint-length.mjs";

const file = "apps/extension/src/savi/lookup/gloss.ts";
const atLimit = "render();\n".repeat(LIMIT);
const tooLong = atLimit + "save();";

test("the 500th code line is allowed, even with comments and CRLF", () => {
  assert.equal(LIMIT, 500);
  const text = "/* heading\n * details */\n\n" + atLimit + "// footer";
  assert.equal(violation(file, text.replaceAll("\n", "\r\n")), undefined);
  assert.equal(violation(file, atLimit.trimEnd()), undefined);
  const problem = violation(file, tooLong);
  assert.ok(problem.startsWith(file));
  assert.match(problem, /501 code lines.*500.*pure decisions/);
});

test("an embedded NUL does not hide the rest of a source file", () => {
  const source = "const key = 'a\0b';\n" + atLimit;
  assert.match(violation(file, source), /501 code lines/);
});

test("count mixed lines and preserve comment markers in strings", () => {
  const samples = [
    ["ts", 'let url = "https://a"; // note\n/* a\n b */ send(url);', 2],
    ["tsx", "<p>\n{/* label */}\n{text}\n</p>", 3],
    ["jsx", "<p>\n{ /* a\n b */ }\n</p>", 2],
    ["tsx", "const raw = `a\n{/* text */}\nb`;", 3],
    ["rs", '/// docs\nfn f() {\n/* block\n */ let s = r#"//"#;\n}', 3],
    ["swift", "/* note */\nplay() // resume", 1],
    ["java", "/** note */\nstart();\n// end", 1],
    ["py", "# note\nprint('#')", 1],
    ["sql", "-- query\nselect '--'; /* note */", 1],
    ["css", "/* note */\n.a { color: red; }", 1],
    ["html", "<!-- note -->\n<main></main>", 1],
  ];
  for (const [ext, text, count] of samples) {
    assert.equal(codeLines(language("feature." + ext), text), count, ext);
  }
});

test("check source, native, test, extension and tooling files", () => {
  for (const path of [
    file,
    "scripts/test.mjs",
    "packages/ui/src/a.test.tsx",
    "apps/mobile/A.java",
    "apps/mobile/A.swift",
    "data/reader.ts",
    ".github/workflows/test.yml",
  ])
    assert.ok(language(path), path);
  for (const path of [
    "docs/reading.md",
    "frequencies.tsv",
    "src/input.json",
    "vendor/pkg/main.js",
    "app/dist/index.js",
    "api/types.generated.ts",
    "app/gradlew",
    "pnpm-lock.yaml",
  ])
    assert.equal(language(path), undefined, path);
});

test("both staged and revision audits use the supplied snapshot", () => {
  const snapshot = {
    changed: new Map([
      [file, "M"],
      ["src/old.java", "D"],
      ["docs/notes.md", "A"],
    ]),
    read(path, old) {
      assert.equal(path, file);
      return old ? atLimit : tooLong;
    },
  };
  for (const fast of [true, false]) {
    const { errors } = audit(snapshot, fast);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /501 code lines/);
  }
});

test("all source fits the limit or has an exact review request", () => {
  const { checked, errors } = scanLength({ includeUntracked: true });
  assert.ok(checked > 0);
  assert.deepEqual(errors, [], errors.join("\n"));
});
