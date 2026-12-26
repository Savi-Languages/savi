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
  for (const input of ["apps/web/qa/reading.tsx", "apps/web/src/index.css"]) {
    assert.ok(paths.includes(input), `${input} must select the native builds`);
  }
});
