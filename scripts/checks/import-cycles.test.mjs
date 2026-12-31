import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { cycleCheck } from "./import-cycles.mjs";
import { imports } from "./lint-architecture.mjs";

const ts = createRequire(
  new URL("../../packages/ui/package.json", import.meta.url),
)("typescript");

function check(files, baseline = []) {
  const cycles = cycleCheck(ts, baseline);
  for (const [file, contents] of Object.entries(files)) {
    if (file.endsWith("package.json")) cycles.workspace(file, contents);
    else imports(file, contents, undefined, cycles);
  }
  return cycles.issues();
}

test("reports a cycle through a barrel, JS suffix and require", () => {
  const issues = check({
    "a.ts": 'import "./dir";',
    "dir/index.ts": 'export * from "../b.js";',
    "b.tsx": 'const a = require("./a");',
  });
  assert.match(issues[0], /a\.ts -> dir\/index\.ts -> b\.tsx -> a\.ts/);
});

test("handles require aliases and self imports", () => {
  const issues = check({
    "a.ts": 'import b = require("./b"); b();',
    "b.ts": 'import "./a";',
    "self.cjs": 'require("./self.cjs");',
  });
  assert.match(issues.join("\n"), /a\.ts -> b\.ts -> a\.ts/);
  assert.match(issues.join("\n"), /self\.cjs -> self\.cjs/);
});

test("ignores erased dependencies, lazy loads and declarations", () => {
  const issues = check({
    "a.ts": [
      'import type { T } from "./b";',
      'export type { T } from "./b";',
      'import { type X } from "./b";',
      'export { type X } from "./b";',
      'import type B = require("./b");',
      'type Y = import("./b").Y;',
      'import { Foo } from "./b";',
      "export type F = Foo;",
      'import "./types";',
      'const load = () => import("./b");',
    ].join("\n"),
    "b.ts": 'import "./a";',
    "types.d.ts": 'import "./a";',
  });
  assert.deepEqual(issues, []);
});

test("verbatim web modules preserve inline type dependencies", () => {
  for (const keyword of ["import", "export"]) {
    const scan = (code) =>
      check({
        "apps/web/src/a.ts": keyword + " " + code + ' from "./b";',
        "apps/web/src/b.ts": 'import "./a";',
      });
    assert.deepEqual(scan("type { T }"), []);
    assert.match(scan("{ type T }")[0], /Circular import/);
  }
});

test("keeps value bindings and extension aliases in the graph", () => {
  const issues = check({
    "apps/extension/src/lib/a.ts": [
      'import { type T, run } from "@/lib/b";',
      "run();",
    ].join("\n"),
    "apps/extension/src/lib/b.ts": 'export { run } from "./a";',
  });
  assert.match(issues[0], /lib\/a\.ts -> apps\/extension\/src\/lib\/b\.ts/);
});

test("resolves host aliases and workspace package subpaths", () => {
  const issues = check({
    "apps/mobile/src/a.ts": 'import "@ui/b";',
    "packages/ui/src/b.ts": 'import "@savi/shared/feature";',
    "packages/shared/src/c.ts": 'import "../../../apps/mobile/src/a";',
    "packages/shared/package.json": {
      name: "@savi/shared",
      exports: { "./feature": "./src/c.ts" },
    },
  });
  assert.match(issues[0], /a\.ts -> packages\/ui\/src\/b\.ts -> packages/);
});

test("sharing a dependency does not form a cycle", () => {
  assert.deepEqual(
    check({
      "a.ts": 'import "./b"; import "./c";',
      "b.ts": 'import "./c";',
      "c.ts": 'import "external";',
    }),
    [],
  );
});

test("checks each directed edge and retires resolved cycles", () => {
  const files = {
    "a.ts": 'import "./b";',
    "b.ts": 'import "./a"; import "./c";',
    "c.ts": 'import "./b";',
  };
  const known = [
    ["a.ts", "b.ts"],
    ["b.ts", "a.ts"],
    ["b.ts", "c.ts"],
    ["c.ts", "b.ts"],
  ];
  assert.deepEqual(check(files, known), []);
  const added = { ...files, "a.ts": 'import "./b"; import "./c";' };
  assert.deepEqual(check(added, known), [
    "Circular import: a.ts -> c.ts -> b.ts -> a.ts",
  ]);
  const fixed = check({ ...files, "c.ts": "" }, known);
  assert.equal(fixed.length, 2);
  assert.match(fixed[0], /Remove resolved circular import/);
});
