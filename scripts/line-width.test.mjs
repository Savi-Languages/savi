// Two jobs in one file, deliberately.
//
// The unit tests below pin the ratchet's behaviour — above all that going
// UNDER the baseline passes, because a check that punishes an improvement is
// a check someone deletes.
//
// The last test is the enforcement itself: it runs the real check over the
// real repo. That is what puts an 80-column limit in `pnpm test:scripts` —
// which CI already runs on all three Rust legs, so none of this needed a
// workflow change.

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import {
  EXTENSIONS,
  LIMIT,
  compare,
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
  assert.equal(isChecked("docs/chat-scenes.md"), false);
  assert.equal(isChecked("package.json"), false);
});

test("skips what nobody wrote by hand", () => {
  assert.equal(isChecked("node_modules/x/index.js"), false);
  assert.equal(isChecked("apps/desktop/dist-probe/assets/index-a.js"), false);
  assert.equal(isChecked("crates/savi-daemon/src/data/rtk-kanji.json"), false);
  assert.equal(isChecked("apps/web/dist/main.js"), false);
  // A lockfile is a .yaml the resolver wrote, and it would have been the
  // fourth-largest entry in the baseline.
  assert.equal(isChecked("pnpm-lock.yaml"), false);
});

test("fails a file that gained a long line", () => {
  const long = `${"x".repeat(LIMIT + 1)}\n${"y".repeat(LIMIT + 1)}`;
  const violations = scan(["a.ts"], () => long);
  const { regressions } = compare(violations, { "a.ts": 1 });
  assert.equal(regressions.length, 1);
  assert.equal(regressions[0].allowed, 1);
  assert.equal(regressions[0].actual, 2);
  // The lines come with it: a count alone gives the author nowhere to look.
  assert.deepEqual(
    regressions[0].lines.map((l) => l.line),
    [1, 2],
  );
});

test("fails a NEW file's first long line", () => {
  const violations = scan(["new.rs"], () => "z".repeat(LIMIT + 1));
  assert.equal(compare(violations, {}).regressions.length, 1);
});

test("passes a file that is under its baseline, and offers to bank it", () => {
  // The whole point. Failing here would make the ratchet something to switch
  // off rather than something to pay down.
  const violations = scan(["a.ts"], () => "x".repeat(LIMIT + 1));
  const { regressions, improved } = compare(violations, { "a.ts": 4 });
  assert.deepEqual(regressions, []);
  assert.deepEqual(improved, [{ path: "a.ts", allowed: 4, actual: 1 }]);
});

test("notices a file that went all the way clean", () => {
  const { regressions, improved } = compare({}, { "a.ts": 3 });
  assert.deepEqual(regressions, []);
  assert.deepEqual(improved, [{ path: "a.ts", allowed: 3, actual: 0 }]);
});

test("THE REPO: no file is over its line-width baseline", () => {
  // The enforcement. `--update` is how a deliberate exception is recorded,
  // and the commit message is where it is justified.
  const run = () =>
    execFileSync("node", [join(ROOT, "scripts/line-width.mjs")], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.doesNotThrow(run);
});
