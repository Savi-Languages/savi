// The counters are the part worth testing: a summary that says "everything
// green" while a suite failed is worse than no summary. Each one is fed real
// output from the tool it parses.

import assert from "node:assert/strict";
import test from "node:test";

import { COUNTERS, stepsFor } from "./test-all.mjs";

test("vitest: sums the packages, green", () => {
  const out = [
    " Test Files  101 passed (101)",
    "      Tests  1226 passed (1226)",
    " Test Files  3 passed (3)",
    "      Tests  49 passed (49)",
  ].join("\n");
  assert.deepEqual(COUNTERS.vitest(out), { passed: 1275, failed: 0 });
});

test("vitest: sees a failure in the middle of a green run", () => {
  // The shape that matters. `Tests  1 failed | 1225 passed (1226)` has the
  // word "passed" in it, so a naive regex reports 1225 and no failures.
  const out = [
    "      Tests  1 failed | 1225 passed (1226)",
    "      Tests  49 passed (49)",
  ].join("\n");
  assert.deepEqual(COUNTERS.vitest(out), { passed: 1274, failed: 1 });
});

test("node:test: both reporter styles", () => {
  assert.deepEqual(COUNTERS.nodeTest("# pass 243\n# fail 0\n"), {
    passed: 243,
    failed: 0,
  });
  assert.deepEqual(COUNTERS.nodeTest("ℹ pass 243\nℹ fail 2\n"), {
    passed: 243,
    failed: 2,
  });
  assert.equal(COUNTERS.nodeTest("no summary here"), null);
});

test("cargo: sums every target's result line", () => {
  const out = [
    "test result: ok. 251 passed; 0 failed; 0 ignored; 0 measured",
    "test result: ok. 33 passed; 0 failed; 0 ignored; 0 measured",
    "test result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured",
  ].join("\n");
  assert.deepEqual(COUNTERS.cargo(out), { passed: 285, failed: 2 });
});

test("cargo: a build failure has no result line and counts as a check", () => {
  // Not `{passed: 0, failed: 0}` — that would read as "zero tests, all fine".
  // Returning null makes the step report as a single failed check instead.
  assert.equal(COUNTERS.cargo("error: could not compile `savi-daemon`"), null);
});

test("the slow and the browser-driven steps are opt-in", () => {
  const names = (o) => stepsFor(o).map((s) => s.name);
  assert.ok(!names({}).includes("mobile"));
  assert.ok(names({ mobile: true }).includes("mobile"));
  // --quick drops the three cargo suites and nothing else.
  const full = names({});
  const quick = names({ quick: true });
  assert.deepEqual(
    full.filter((n) => !quick.includes(n)),
    ["savi-core", "savi-cloud", "savi-daemon"],
  );
});

test("every step names a command", () => {
  for (const s of stepsFor({ mobile: true })) {
    assert.ok(Array.isArray(s.cmd) && s.cmd.length > 0, s.name);
  }
});
