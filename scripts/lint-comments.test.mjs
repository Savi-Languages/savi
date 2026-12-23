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
