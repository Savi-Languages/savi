import assert from "node:assert/strict";
import test from "node:test";
import { crateIssues, forbidden, imports } from "./lint-architecture.mjs";

test("shared packages cannot reach into host apps", () => {
  const path = "packages/ui/src/views/Screen.tsx";
  const text = [
    'import { open } from "@tauri-apps/api/core";',
    'export * from "../../../../apps/mobile/src/Player";',
    'const request = import("@capacitor/core");',
    'type A = import("@savi/desktop").A;',
    'const M = require("@savi/mobile");',
    'const hint = "import @capacitor/core";',
    'import type { Event } from "@savi/shared";',
  ];
  assert.deepEqual(
    imports(path, text.join("\n")).map((s) => s.split(":")[1]),
    ["1", "2", "3", "4", "5"],
  );
  assert.ok(forbidden("packages/shared/package.json", "react"));
  assert.ok(forbidden("packages/shared/src/a.ts", "../../ui/src/index"));
});

test("keep each platform adapter in its host", () => {
  const fixture = "../../web/qa/reading";
  assert.ok(!forbidden("apps/mobile/src/qaReading.ts", fixture));
  assert.ok(forbidden("apps/mobile/src/main.tsx", fixture));
  assert.ok(forbidden("apps/web/src/x.ts", "../../desktop/src/a"));
  assert.ok(forbidden("apps/web/src/x.ts", "@capacitor/core"));
  assert.ok(!forbidden("apps/mobile/src/x.ts", "@capacitor/core"));
  assert.ok(!forbidden("apps/desktop/src/x.ts", "@tauri-apps/api"));
  assert.ok(!forbidden("apps/web/src/x.ts", "@savi/ui"));
});

test("Rust libraries stay independent of the app and backend crates", () => {
  const pkg = (name, dep) => ({ name, dependencies: [{ name: dep }] });
  assert.equal(
    crateIssues([
      pkg("savi-core", "tauri"),
      pkg("savi-core", "savi-study"),
      pkg("savi-cloud", "savi-daemon"),
      pkg("savi-study", "savi"),
      pkg("savi-daemon", "savi-study"),
      pkg("savi-study", "savi-core"),
      pkg("savi", "tauri-plugin-http"),
    ]).length,
    4,
  );
});
