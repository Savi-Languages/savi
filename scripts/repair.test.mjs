import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, run } from "./repair.mjs";
import { boundary, context } from "./repair-context.mjs";

const file = "apps/mobile/src/cloud.test.ts";
const name = fileURLToPath(new URL("../" + file, import.meta.url));
const bug = "cloud rejects a different host";
const guard = "cloud accepts the configured host";

function check({
  status = "failed",
  other = "passed",
  baseline,
  failure = "AssertionError: expected refusal",
  source = "original",
  exit = status === "passed" ? 0 : 1,
  extra = [],
} = {}) {
  const tests = [
    { fullName: bug, status, failureMessages: [failure] },
    { fullName: guard, status: other },
    ...extra,
  ];
  const report = {
    success: exit === 0,
    testResults: [{ name, assertionResults: tests }],
  };
  return evaluate(report, exit, file, source, "rejects", "accepts", baseline);
}

test("accepts one failing assertion then the same pair passing", () => {
  const before = check();
  const baseline = before.split("Baseline: ")[1];
  assert.ok(baseline);
  const green = { status: "passed", baseline };
  assert.match(check(green), /Compatibility passed/);
  assert.throws(() => check({ ...green, source: "changed" }), /baseline/);
  assert.throws(() => check({ ...green, exit: 1 }), /clean run/);
  assert.throws(() => check({ baseline }), /clean run/);
});

test("a passing baseline or a runner failure cannot reproduce the bug", () => {
  assert.throws(() => check({ status: "passed" }), /assertion/);
  assert.throws(() => check({ failure: "Error: timed out" }), /assertion/);
  assert.throws(() => check({ exit: null }), /assertion/);
  assert.throws(() =>
    check({ extra: [{ fullName: "other", status: "failed" }] }),
  );
});

test("requires a distinct, unambiguous, passing neighbor", () => {
  for (const other of ["failed", "pending", "skipped"]) {
    assert.throws(() => check({ other }), /Compatibility/);
  }
  const extra = [{ fullName: "also accepts", status: "passed" }];
  assert.throws(() => check({ extra }), /one test/);
  const suite = {
    name,
    assertionResults: [{ fullName: bug, status: "passed" }],
  };
  const report = { testResults: [suite] };
  assert.throws(
    () => evaluate(report, 0, file, "", "cloud", "host"),
    /different/,
  );
  assert.throws(
    () => evaluate(report, 0, file, "", "cloud", "absent"),
    /one test/,
  );
  assert.throws(() => run(["after", file, bug, guard]), /baseline/);
});

test("context separates platform callers and leaves local values out", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "savi-context-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "-q");
  const files = [
    file,
    "apps/web/src/main.ts",
    "apps/desktop/src-tauri/src/lib.rs",
    "apps/mobile/android/app/src/main/Audio.java",
    "apps/mobile/ios/App/App/Audio.swift",
    "packages/ui/src/lib/client.ts",
    "crates/savi-cloud/src/lib.rs",
    ".github/workflows/deploy-web.yml",
    "apps/web/README.md",
    "apps/web/.env",
    "apps/web/dist/generated.js",
    "apps/mobile/native/vendor/lib.rs",
  ];
  for (const f of files) {
    mkdirSync(dirname(join(cwd, f)), { recursive: true });
    writeFileSync(join(cwd, f), "OTHER_KEY\nCLOUD_KEY=private-value\n");
  }
  git("-c", "core.autocrlf=false", "add", "-f", "--", ...files);
  writeFileSync(join(cwd, "apps/web/src/local.ts"), "CLOUD_KEY");
  const hits = context(cwd, file, "CLOUD_KEY");
  for (const f of files.slice(0, 9)) assert.ok(hits.includes(f + ":2"), f);
  assert.match(hits, /Target — mobile\n/);
  for (const label of [
    "web",
    "mobile/android",
    "mobile/ios",
    "desktop/native",
    "shared/ui",
    "rust/savi-cloud",
    "deployment",
  ]) {
    assert.ok(hits.includes("Reference only — " + label));
  }
  assert.doesNotMatch(hits, /private-value|\.env|generated|vendor|local.ts/);
  assert.equal(boundary("apps/mobile/native/src/lib.rs"), "mobile/native");
  assert.throws(() => context(cwd, file, "KEY"), /No tracked/);
  assert.throws(() => context(cwd, file, "--help"), /identifier/);
});
