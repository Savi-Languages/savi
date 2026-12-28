import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  attributesApply,
  fixFile,
  fixable,
  offenders,
  parseEol,
  toLf,
} from "./eol-check.mjs";

// Real `git ls-files --eol -z` records, fixed-width fields and all.
const rec = (i, w, attr, path) =>
  `i/${i}`.padEnd(8) +
  `w/${w}`.padEnd(8) +
  `attr/${attr}`.padEnd(22) +
  `\t${path}\0`;

test("parses the fields and the path", () => {
  const out =
    rec("lf", "lf", "text=auto eol=lf", "packages/ui/src/lib/format.ts") +
    rec("-text", "-text", "-text", "apps/desktop/src-tauri/icons/icon.png");
  assert.deepEqual(parseEol(out), [
    {
      index: "lf",
      worktree: "lf",
      attr: "text=auto eol=lf",
      path: "packages/ui/src/lib/format.ts",
    },
    {
      index: "-text",
      worktree: "-text",
      attr: "-text",
      path: "apps/desktop/src-tauri/icons/icon.png",
    },
  ]);
});

test("a path with a space survives, which is why -z is used", () => {
  const out = rec("lf", "crlf", "text=auto eol=lf", "docs/a file.md");
  assert.equal(parseEol(out)[0].path, "docs/a file.md");
});

test("finds CRLF and mixed, and leaves binary alone", () => {
  const rows = parseEol(
    rec("lf", "lf", "text=auto eol=lf", "fine.ts") +
      rec("lf", "crlf", "text=auto eol=lf", "stale.ts") +
      rec("lf", "mixed", "text=auto eol=lf", "worse.ts") +
      rec("-text", "-text", "-text", "icon.png"),
  );
  assert.deepEqual(
    offenders(rows).map((r) => r.path),
    ["stale.ts", "worse.ts"],
  );
});

test("tells the two CRLF causes apart", () => {
  // Attributes in effect: only the working tree is stale.
  const inEffect = parseEol(rec("lf", "crlf", "text=auto eol=lf", "a.ts"));
  assert.ok(attributesApply(inEffect));
  // Attributes absent: `.gitattributes` has not been pulled. This is the
  // state the first round of advice was given against, where the remedy
  // restores CRLF and looks like it did nothing.
  const absent = parseEol(rec("lf", "crlf", "", "a.ts"));
  assert.equal(attributesApply(absent), false);
});

test("ignores a record it cannot parse rather than crashing", () => {
  assert.deepEqual(parseEol("nonsense\0"), []);
  assert.deepEqual(parseEol(""), []);
});

test("THE REPO: no tracked file is CRLF in the working tree", () => {
  const out = execFileSync("node", ["scripts/checks/eol-check.mjs"], {
    encoding: "utf8",
  });
  assert.match(out, /line endings ok: \d+ tracked files, none CRLF/);
});

test("toLf: CRLF becomes LF and nothing else moves", () => {
  assert.equal(toLf(Buffer.from("a\r\nb\r\n")).toString(), "a\nb\n");
  // Already LF is untouched, so a second run is a no-op.
  assert.equal(toLf(Buffer.from("a\nb\n")).toString(), "a\nb\n");
  // A lone CR is content, not a line ending Git put there.
  assert.equal(toLf(Buffer.from("a\rb\r\nc")).toString(), "a\rb\nc");
});

test("toLf: multi-byte UTF-8 survives byte for byte", () => {
  // The repo is full of Japanese. Decoding wrongly here would corrupt
  // every one of those files while "fixing" their line endings.
  const src = Buffer.from("取締役\r\n黙秘[もくひ]\r\n—\r\n", "utf8");
  const out = toLf(src);
  assert.equal(out.toString("utf8"), "取締役\n黙秘[もくひ]\n—\n");
  // And with an invalid sequence in the middle, which latin1 cannot trip on.
  const odd = Buffer.from([0x61, 0xff, 0xfe, 0x0d, 0x0a, 0x62]);
  assert.deepEqual([...toLf(odd)], [0x61, 0xff, 0xfe, 0x0a, 0x62]);
});

test("fixFile: rewrites in place, reports whether it did anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "eol-"));
  const file = join(dir, "a.ts");
  writeFileSync(file, "x\r\ny\r\n");
  assert.equal(fixFile(file), true);
  assert.equal(readFileSync(file, "utf8"), "x\ny\n");
  // Idempotent: the second pass finds nothing to do.
  assert.equal(fixFile(file), false);
});

test("fixable: only what is CRLF on disk and LF in the index", () => {
  const rows = parseEol(
    rec("lf", "crlf", "text=auto eol=lf", "stale.ts") +
      rec("crlf", "crlf", "text=auto eol=lf", "committed-crlf.ts") +
      rec("lf", "lf", "text=auto eol=lf", "fine.ts") +
      rec("-text", "-text", "-text", "icon.png"),
  );
  // A file that is CRLF in the INDEX would become a diff if rewritten,
  // so it is reported and left to a person.
  assert.deepEqual(
    fixable(rows).map((r) => r.path),
    ["stale.ts"],
  );
  assert.equal(offenders(rows).length, 2);
});
