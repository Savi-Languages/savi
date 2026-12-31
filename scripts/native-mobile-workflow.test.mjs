import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("native QA builds cover the Reading fixture and its stylesheet", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/native-mobile.yml", import.meta.url),
    "utf8",
  );
  const mainPush = new RegExp(
    String.raw`^  push:\r?\n    branches: \[main\]\r?\n` +
      String.raw`    paths:\r?\n((?: {6}- .*\r?\n)+)`,
    "m",
  );
  const mainPushPaths = workflow.match(mainPush)?.[1];
  assert.ok(mainPushPaths, "expected a path-filtered main push trigger");
  const paths = [...mainPushPaths.matchAll(/^ {6}- "([^"]+)"/gm)].map(
    ([, path]) => path,
  );
  for (const input of [
    "apps/web/qa/reading.tsx",
    "apps/web/qa/readingWav.ts",
    "apps/web/src/index.css",
  ]) {
    assert.ok(paths.includes(input), `${input} must select the native builds`);
  }
});

test("Android-only runs are opt-in and never suppress iOS on main", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/native-mobile.yml", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const [triggers, jobs] = workflow.split("\njobs:\n");
  assert.doesNotMatch(triggers, /pull_request/);
  assert.match(triggers, /workflow_dispatch:\s+inputs:\s+android_only:/);
  assert.match(triggers, /type: boolean\n        default: false/);
  const [android, ios] = jobs.split("\n  ios:\n");
  assert.match(android, /runs-on: ubuntu-latest/);
  assert.doesNotMatch(android, /android_only/);
  const condition = "github.event_name == 'push' || !inputs.android_only";
  assert.equal(ios.split("\n")[0].trim(), "if: " + condition);
  assert.match(triggers, /default: macos-latest/);
  assert.match(ios, /'macos-15-intel' && 'macos-15-intel'/);
  assert.match(ios, /\|\| 'macos-latest'/);
});

test("manual iOS QA tests local capture recovery before launch", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/native-mobile.yml", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const ios = workflow.split("\n  ios:\n")[1];
  const capture =
    "swift test --package-path apps/mobile/ios/SaviCaptureKit --jobs 1";
  const index = ios.indexOf(capture);
  assert.ok(index > 0, "run the native capture tests");
  assert.ok(index < ios.indexOf("node scripts/ios-qa-smoke.mjs"));
  assert.match(
    ios.slice(0, index),
    /if: github\.event_name == 'workflow_dispatch'\n        run: $/,
  );
});
