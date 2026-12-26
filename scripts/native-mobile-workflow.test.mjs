import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import test from "node:test";

test("native QA builds run on main for a Reading fixture-only change", () => {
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
  const paths = [...mainPushPaths.matchAll(/^ {6}- "([^"]+)"/gm)];
  assert.ok(
    paths.some(([, glob]) => matchesGlob("apps/web/qa/reading.tsx", glob)),
    "Reading fixture changes must select the native QA builds",
  );
});
