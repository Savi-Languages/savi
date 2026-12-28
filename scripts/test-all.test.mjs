// The counters are the part worth testing: a summary that says "everything
// green" while a suite failed is worse than no summary. Each one is fed real
// output from the tool it parses.

import assert from "node:assert/strict";
import test from "node:test";

import {
  COUNTERS,
  CRLF_SUSPECT_FILES,
  SHELL_METACHARACTERS,
  stepsFor,
} from "./test-all.mjs";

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

test("vitest: a crash is not an empty suite", () => {
  // The Windows failure: rollup's native module was missing, vitest never
  // started, and the summary read "typescript  FAIL  0 passed" — which
  // looks like a suite with no tests in it. null makes it a failed check.
  const crash = [
    "packages/ui test: Error: Cannot find module",
    "@rollup/rollup-win32-arm64-msvc",
    " ELIFECYCLE  Command failed with exit code 1.",
  ].join("\n");
  assert.equal(COUNTERS.vitest(crash), null);
  // And a genuinely empty-but-working run still reports as a count.
  assert.deepEqual(COUNTERS.vitest("      Tests  0 passed (0)"), {
    passed: 0,
    failed: 0,
  });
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

test("playwright: the list reporter's tail", () => {
  assert.deepEqual(COUNTERS.playwright("  48 passed (43.3s)\n"), {
    passed: 48,
    failed: 0,
  });
  // The failed count sits above the passed one, with the failing test
  // names indented under it — the anchored match must not read one of
  // those names as a count.
  const red = [
    "  6 failed",
    "    [small-phone] › qa/study/review.spec.ts:403:1 › the review menu …",
    "    [desktop] › qa/study/review.spec.ts:403:1 › the review menu …",
    "  48 passed (43.3s)",
  ].join("\n");
  assert.deepEqual(COUNTERS.playwright(red), { passed: 48, failed: 6 });
  assert.equal(COUNTERS.playwright("no summary here"), null);
});

test("mobile runs by default, and only --no-mobile drops it", () => {
  const names = (o) => stepsFor(o).map((s) => s.name);
  assert.ok(names({}).includes("mobile"));
  assert.ok(names({ quick: true }).includes("mobile"));
  assert.ok(!names({ mobile: false }).includes("mobile"));
  // --quick drops the cargo suites and nothing else.
  const full = names({});
  const quick = names({ quick: true });
  assert.deepEqual(
    full.filter((n) => !quick.includes(n)),
    ["savi-core", "savi-study", "savi-cloud", "savi-daemon"],
  );
});

test("a missing browser fails, and says how to get past it", () => {
  const mobile = stepsFor({}).find((s) => s.name === "mobile");
  assert.ok(
    mobile.hintWhen(
      "Executable doesn't exist at /Users/x/Library/Caches/ms-playwright",
    ),
  );
  assert.ok(
    mobile.hintWhen(
      "Please run the following command to download\n" +
        "npx playwright install",
    ),
  );
  // Both ways out are named: install the browsers, or opt the step out.
  assert.match(mobile.hint, /playwright install/);
  assert.match(mobile.hint, /--no-mobile/);
  // And the install command must be the one that actually RESOLVES.
  // `pnpm exec playwright` fails at the repo root, because
  // `@playwright/test` belongs to apps/web alone — the first version of
  // this hint printed exactly that, and it read as "Playwright is not
  // installed" rather than "you are in the wrong package".
  assert.match(mobile.hint, /--filter @savi\/web exec playwright install/);
  // An ordinary red run must not be told to install a browser, and must
  // not be excused either — there is no skip outcome at all now.
  assert.equal(mobile.hintWhen("  6 failed\n  48 passed (43.3s)\n"), false);
  assert.equal("skipWhen" in mobile, false);
});

test("every step names a command", () => {
  for (const s of stepsFor({ mobile: true })) {
    assert.ok(Array.isArray(s.cmd) && s.cmd.length > 0, s.name);
  }
});

test("no step's arguments would be parsed by cmd.exe", () => {
  // Windows starts these through a shell, because `pnpm` is `pnpm.cmd`
  // there and spawn cannot run a batch file directly. That makes `& | < > ^`
  // syntax rather than text. Globs are fine — cmd does not expand them, so
  // prettier receives its own pattern.
  for (const step of stepsFor({ mobile: true })) {
    for (const arg of step.cmd) {
      assert.ok(
        !SHELL_METACHARACTERS.test(arg),
        `${step.name}: ${arg} would be parsed by cmd.exe`,
      );
    }
  }
});

test("a repo-wide prettier failure is diagnosed as line endings", () => {
  const prettier = stepsFor({}).find((s) => s.name === "prettier --check");
  // The real Windows output: every text file in the repo, none of them
  // actually misformatted.
  const windows =
    "Checking formatting...\n[warn] apps/web/src/App.tsx\n" +
    "[warn] Code style issues found in 335 files. Run Prettier with " +
    "--write to fix.";
  assert.ok(prettier.hintWhen(windows));
  // An ordinary lapse must NOT be told it is a line-ending problem.
  const ordinary =
    "Checking formatting...\n[warn] scripts/test-all.test.mjs\n" +
    "[warn] Code style issues found in 1 file. Run Prettier with " +
    "--write to fix.";
  assert.equal(prettier.hintWhen(ordinary), false);
  assert.equal(prettier.hintWhen("Checking formatting...\n"), false);
  // The hint points at the check that actually knows.
  assert.match(prettier.hint, /pnpm lint:eol/);
  assert.ok(CRLF_SUSPECT_FILES > 1);
});

test("the eol check runs before prettier: cause before symptom", () => {
  const names = stepsFor({}).map((s) => s.name);
  assert.ok(names.indexOf("lint:eol") < names.indexOf("prettier --check"));
});
