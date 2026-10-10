import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

import { attributesApply, offenders, parseEol } from "./eol-check.mjs";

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
  const out = execFileSync("node", ["scripts/eol-check.mjs"], {
    encoding: "utf8",
  });
  assert.match(out, /line endings ok: \d+ tracked files, none CRLF/);
});
