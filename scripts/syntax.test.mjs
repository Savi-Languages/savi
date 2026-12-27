// Every script in here must at least PARSE.
//
// Written because eight of them did not, and the suite had nothing to say
// about it. `scripts/` holds build and toolchain code that mostly runs on CI
// or on a release machine, so a file with a syntax error in it can sit in the
// repo for a long time and only break the one person building for Windows.
//
// A mechanical rewrite across the repo (the 80-column sweep) is exactly the
// kind of change that produces one, which is how it happened: a stray quote
// from `split-strings.mjs`, in files whose own tests nobody had reason to run.

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const scripts = execFileSync("git", ["ls-files", "-z", "scripts"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\0")
  .filter((p) => p.endsWith(".mjs") || p.endsWith(".js"));

test("there are scripts to check at all", () => {
  // Guards the guard: a glob that quietly matched nothing would make every
  // assertion below vacuous.
  assert.ok(scripts.length > 5, `only found ${scripts.length}`);
});

for (const script of scripts) {
  test(`${script} parses`, () => {
    assert.doesNotThrow(() =>
      execFileSync("node", ["--check", join(ROOT, script)], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  });
}
