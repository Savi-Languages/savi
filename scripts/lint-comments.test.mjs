import assert from "node:assert/strict";
import test from "node:test";
import { check, scanComments } from "./lint-comments.mjs";

test("flag disabled statements and literal setter narration", () => {
  const lines = [
    "// let mut old = db.load();",
    "// app.set_activation_policy(tauri::ActivationPolicy::Accessory);",
    "// Set the is playing state to true.",
    "setIsPlaying(true);",
    "// A transient zero on seek must not erase the last saved position.",
    "setIsPlaying(false);",
    "/// db.load();",
    "// Example: play();",
    'const x = "// const a = b;";',
  ];
  assert.deepEqual(
    check(lines.join("\r\n")).map(([n]) => n),
    [1, 2, 3],
  );
});

test("comment checks in maintained source", () => {
  const errors = scanComments();
  assert.deepEqual(errors, [], errors.join("\n"));
});

test("include native and QA code but leave generated builds alone", () => {
  const seen = [];
  const files = [
    "apps/mobile/ios/App/App/Bridge.swift",
    "apps/mobile/android/app/src/main/java/Player.java",
    "apps/mobile/android/app/src/test/Reader.kt",
    "apps/web/qa/choice.spec.ts",
    "crates/savi-study/tests/reader.rs",
    "apps/desktop/src-tauri/build.rs",
    "apps/mobile/native/vendor/source.ts",
    "apps/mobile/ios/App/Pods/Generated.swift",
    "apps/mobile/android/app/build/generated/Host.java",
    "apps/mobile/android/app/src/main/assets/public/main.js",
    "apps/web/dist/app.js",
  ];
  const errors = scanComments(files, (file) => {
    seen.push(file);
    return "// load();";
  });
  assert.deepEqual(seen, files.slice(0, 6));
  assert.equal(errors.length, 6);
});

test("remove fix logs and compact code, keep constraints and docs", () => {
  const sample = [
    "//retry();",
    "/* const stale = read(); */",
    "// return false;",
    "// Fixed in PR #104.",
    "// Fix: removed retry",
    "// Retry only after commit to avoid duplicate writes.",
    "/// retry();",
    "//! retry();",
    "// Example: retry();",
    "// Fixed cost is independent of the number of languages.",
    "const link = 'https://example.org';",
  ];
  assert.deepEqual(
    check(sample.join("\n")).map(([n]) => n),
    [1, 2, 3, 4, 5],
  );
});
