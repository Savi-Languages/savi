#!/usr/bin/env node
// Get `it("…", async () => {` under 80 columns.
//
// These are the last large group in the TS files — 187 of them — and no
// formatter will fix one. prettier has a special case for test calls: when
// the first argument is a plain string literal and the last is a function of
// at most one parameter, it "hugs" them onto one line WHATEVER the width.
// Verified rather than assumed: a 93-column `it(…)` comes back from prettier
// at 93 columns.
//
// The hug stops the moment the first argument is not a plain literal. So this
// splits the name into two adjacent literals — `"a " + "b"` — and leaves the
// line long; prettier then un-hugs the call and lays it out under 80 by
// itself. Nothing here decides the final shape.
//
// ## Why not shorten the names instead
//
// It would read better, and 140 of the 187 are within six characters of
// fitting. But they are the repo's test documentation, written deliberately,
// and shortening them is 187 wording decisions nobody asked for. This keeps
// every name exactly as its author wrote it: the split is at an existing
// space, the space stays on the first piece, so the two literals concatenate
// to the original string character for character.
//
// Where the name has a comma in it, the split goes just after it, so the
// break lands on a clause boundary and reads as deliberate.
//
//   node scripts/format/wrap-test-names.mjs --check
//   node scripts/format/wrap-test-names.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

import { LIMIT, isChecked } from "../line-width.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** `it(`, `test(`, `describe(`, and their `.skip` / `.each` forms. */
const TEST_CALL = /^(\s*)(it|test|describe)((?:\.\w+)*)\(\s*(["'`])/;

/**
 * The name string's bounds on this line, or null.
 *
 * Only a literal that both opens and closes here counts — a multi-line name
 * is not something to take apart — and only one with no `${…}` in it, since
 * an interpolated name is not a plain literal and prettier is not hugging it
 * in the first place.
 */
export function testName(line) {
  const head = TEST_CALL.exec(line);
  if (!head) return null;
  const quote = head[4];
  const open = head[0].length - 1;
  let i = open + 1;
  while (i < line.length) {
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] === quote) {
      const body = line.slice(open + 1, i);
      // Already concatenated, or interpolated: leave it.
      if (body.includes("${")) return null;
      return { indent: head[1], open, close: i, quote, body };
    }
    i += 1;
  }
  return null;
}

/**
 * Where to cut: just after a comma if there is one, else nearest the middle.
 */
export function cutPoint(body) {
  const spaces = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === " ") spaces.push(i);
  }
  if (spaces.length === 0) return -1;
  // A clause boundary reads as a deliberate wrap rather than an accident.
  const afterComma = spaces.filter((i) => body[i - 1] === ",");
  const candidates = afterComma.length > 0 ? afterComma : spaces;
  const middle = body.length / 2;
  return candidates.reduce((best, i) =>
    Math.abs(i - middle) < Math.abs(best - middle) ? i : best,
  );
}

/** The rewritten line, or null to leave it alone. */
export function splitTestName(line, limit = LIMIT) {
  if (line.replace(/\r$/, "").length <= limit) return null;
  const name = testName(line);
  if (!name) return null;
  const { open, close, quote, body } = name;
  const cut = cutPoint(body);
  if (cut <= 0) return null;
  const first = body.slice(0, cut + 1);
  const second = body.slice(cut + 1);
  if (first === "" || second === "") return null;
  // By construction, but assert it anyway: this is someone's test name.
  if (first + second !== body) return null;
  return (
    line.slice(0, open) +
    `${quote}${first}${quote} + ${quote}${second}${quote}` +
    line.slice(close + 1)
  );
}

export function splitText(text, limit = LIMIT) {
  const out = [];
  let split = 0;
  for (const line of text.split("\n")) {
    const replacement = splitTestName(line, limit);
    if (replacement) {
      out.push(replacement);
      split += 1;
    } else {
      out.push(line);
    }
  }
  return { text: out.join("\n"), split };
}

function main(argv) {
  const check = argv.includes("--check");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (p) =>
        p !== "" &&
        isChecked(p) &&
        // `.mjs` too: `node --test` uses `test("…", () => {` and prettier
        // hugs that exactly as it hugs vitest's `it`.
        [".ts", ".tsx", ".mjs", ".js"].includes(extname(p)),
    );

  let split = 0;
  let touched = 0;
  for (const path of files) {
    const full = join(ROOT, path);
    const before = readFileSync(full, "utf8");
    const res = splitText(before);
    if (res.split === 0 || res.text === before) continue;
    split += res.split;
    touched += 1;
    if (!check) writeFileSync(full, res.text);
  }
  console.log(
    `${check ? "would split" : "split"} ${split} test name(s) in ` +
      `${touched} file(s); prettier lays them out`,
  );
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
