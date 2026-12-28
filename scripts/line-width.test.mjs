// Two jobs in one file, deliberately.
//
// The unit tests below pin what counts as a long line and which files are
// checked at all. The last one is the enforcement: it runs the real check
// over the real repo, which is what puts an 80-column limit in
// `pnpm test:scripts` — and CI already runs that on all three Rust legs, so
// none of this needed a workflow change.

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import {
  EXTENSIONS,
  LIMIT,
  isChecked,
  overLongLines,
  scan,
} from "./line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("finds the lines that are too wide, and says how wide", () => {
  const text = ["short", "x".repeat(LIMIT), "y".repeat(LIMIT + 1)].join("\n");
  assert.deepEqual(overLongLines(text), [{ line: 3, width: LIMIT + 1 }]);
});

test("a line exactly at the limit is fine", () => {
  assert.deepEqual(overLongLines("x".repeat(LIMIT)), []);
});

test("a CRLF checkout is not a repo-wide failure", () => {
  // The \r is not width anybody chose, and counting it would fail every file
  // for a Windows contributor and nobody else.
  assert.deepEqual(overLongLines(`${"x".repeat(LIMIT)}\r`), []);
});

test("checks code, and leaves prose and data alone", () => {
  for (const ext of EXTENSIONS) assert.ok(isChecked(`src/a${ext}`));
  // Hard-wrapping markdown makes a one-word edit reflow a paragraph.
  assert.equal(isChecked("docs/learning/chat-scenes.md"), false);
  assert.equal(isChecked("package.json"), false);
});

test("the extension owns its formatter only inside its workspace", () => {
  assert.equal(isChecked("apps/extension/extension/src/a.ts"), false);
  assert.equal(isChecked("apps/extension-tools/src/a.ts"), true);
  assert.equal(isChecked("scripts/extension.mjs"), true);
  assert.equal(isChecked(".github/workflows/extension.yml"), true);
});

test("skips what nobody wrote by hand", () => {
  assert.equal(isChecked("node_modules/x/index.js"), false);
  assert.equal(isChecked("apps/desktop/dist-probe/assets/index-a.js"), false);
  assert.equal(isChecked("crates/savi-daemon/src/data/rtk-kanji.json"), false);
  assert.equal(isChecked("apps/web/dist/main.js"), false);
  // A lockfile is a .yaml the resolver wrote.
  assert.equal(isChecked("pnpm-lock.yaml"), false);
});

test("reports a long line in any checked file", () => {
  const long = `${"x".repeat(LIMIT + 1)}\n${"y".repeat(LIMIT + 1)}`;
  const violations = scan(["a.ts", "b.md"], () => long);
  // The .md is not checked at all, so only the .ts is reported.
  assert.deepEqual(Object.keys(violations), ["a.ts"]);
  assert.deepEqual(
    violations["a.ts"].map((v) => v.line),
    [1, 2],
  );
});

test("reports nothing for a file that fits", () => {
  assert.deepEqual(
    scan(["a.ts"], () => "x".repeat(LIMIT)),
    {},
  );
});

test("THE REPO: nothing is over 80 columns", () => {
  // Absolute, with no baseline and no allowance list — the backlog this
  // started from (9441 lines) turned out to be entirely solvable, including
  // the prompts, so there is nothing left to excuse. `concat!` in Rust and a
  // template-literal line continuation in TS both wrap a string without
  // changing it, which is what removed the last reason to keep a baseline.
  //
  // Asserting the SUCCESS LINE, not merely that nothing threw.
  // `doesNotThrow` also passes when the script does nothing at all, and
  // that is not hypothetical: on Windows the old main guard compared
  // `import.meta.url` against a hand-built `file://` + argv[1], which is
  // never equal when the path has backslashes. main() never ran, the CLI
  // printed nothing and exited 0, and this test went green while checking
  // no files whatsoever (0.77.48; see scripts/is-main.mjs).
  const out = execFileSync("node", [join(ROOT, "scripts/line-width.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(out, /line width ok: nothing over 80 columns/);
});
