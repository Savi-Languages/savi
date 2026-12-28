import { pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import { isMain } from "./is-main.mjs";

const SELF = fileURLToPath(import.meta.url);
const SELF_URL = import.meta.url;
const DIR = dirname(SELF);

test("true when the file is the one node was given", () => {
  assert.ok(isMain(SELF_URL, SELF));
});

test("true for a relative argv, which is how a shell often passes it", () => {
  // `node scripts/is-main.test.mjs` from the repo root.
  assert.ok(isMain(SELF_URL, "scripts/is-main.test.mjs"));
});

test("false when another file was run", () => {
  assert.equal(isMain(SELF_URL, join(DIR, "test-all.mjs")), false);
});

test("false when there is no argv[1] at all", () => {
  // `node --eval`, or an import with no script path. Spelled `null` and
  // `""` rather than `undefined`, which by design falls through to the
  // default parameter and reads the real `process.argv[1]`.
  assert.equal(isMain(SELF_URL, null), false);
  assert.equal(isMain(SELF_URL, ""), false);
});

test("compares paths, not URL strings", () => {
  // The regression this module exists for. The old spelling built a URL by
  // concatenation, which is only valid when the path starts with `/`:
  //   `file://` + "C:\\dev\\x.mjs"  ->  "file://C:\\dev\\x.mjs"
  // and no amount of that equals "file:///C:/dev/x.mjs". Asserting the
  // CORRECT direction here, since a POSIX runner cannot produce a Windows
  // argv: whatever `pathToFileURL` round-trips must be recognised.
  const url = pathToFileURL(SELF).href;
  assert.equal(url, SELF_URL);
  assert.ok(isMain(url, SELF));
  // And the broken form, demonstrated to be a different string whenever
  // the separator is not `/`.
  const windowsish = "C:\\dev\\savi\\scripts\\test-all.mjs";
  assert.notEqual(
    `file://${windowsish}`,
    "file:///C:/dev/savi/scripts/test-all.mjs",
  );
});

test("every CLI in scripts/ uses it", async () => {
  // The point of the module. A script that spells the check itself is a
  // script that silently does nothing on Windows.
  const { readdirSync, readFileSync } = await import("node:fs");
  const offenders = [];
  for (const name of readdirSync(DIR, { recursive: true })) {
    if (!name.endsWith(".mjs") || name.endsWith(".test.mjs")) continue;
    if (name === "is-main.mjs") continue;
    const src = readFileSync(resolve(DIR, name), "utf8");
    if (/import\.meta\.url === `file:\/\/\$\{process\.argv\[1\]\}`/.test(src)) {
      offenders.push(name);
    }
    if (/new URL\(`file:\/\/\$\{process\.argv\[1\]\}`\)/.test(src)) {
      offenders.push(name);
    }
  }
  assert.deepEqual(offenders, []);
});
