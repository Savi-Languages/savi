import assert from "node:assert/strict";
import test from "node:test";
import { checkSize, fingerprint, parsePolicy } from "./size-policy.mjs";
import { reviewStructure } from "./structure-review.mjs";

const path = "src/player.ts";
const source = "advance();\n".repeat(501);
const entry = {
  path,
  lines: 501,
  category: "state-machine",
  reason: "Keep all queue transitions in one exhaustive switch.",
  verification: "Playback suite covers each event and transition.",
  sha256: fingerprint(source),
};

test("the manifest accepts only exact, justified source requests", () => {
  assert.deepEqual(parsePolicy("[]"), new Map());
  const parsed = parsePolicy(JSON.stringify([entry]));
  assert.deepEqual(parsed.get(path), entry);
  for (const invalid of ["", "{", "null", "{}", "[null]", "[1]"])
    assert.throws(() => parsePolicy(invalid));
  for (const override of [
    { category: "temporary" },
    { reason: "TODO: decide later" },
    { verification: "" },
    { sha256: "123" },
    { lines: 500 },
    { lines: "501" },
    { lines: 501.5 },
    { approved: true },
    { reviewer: "Author" },
    ...[
      "",
      "**/*.ts",
      "../a.rs",
      "a//b.ts",
      "a/./b.ts",
      "/etc/x.ts",
      "C:/views.ts",
      "src\\a.ts",
      "vendor/a.js",
      "notes.md",
      "generated/types.ts",
      "a.js\nb.ts",
    ].map((path) => ({ path })),
  ]) {
    assert.throws(() =>
      parsePolicy(JSON.stringify([{ ...entry, ...override }])),
    );
  }
  assert.throws(() => parsePolicy(JSON.stringify([entry, entry])), /duplicate/);
});

test("an exception covers one exact revision, including comment edits", () => {
  const check = (text) => checkSize(path, text, entry).error;
  assert.equal(check(source), undefined);
  assert.equal(check(source.replaceAll("\n", "\r\n")), undefined);
  for (const changed of [
    source + "play();",
    source + "// a new comment",
    source.replace("advance", "skip"),
  ])
    assert.match(check(changed), /Renew/);
  assert.match(check(""), /unused request/);
  assert.match(check("play();\n".repeat(500)), /unused request/);
  assert.match(checkSize(path, source).error, /501.*sha256=/);
  assert.match(checkSize("other.ts", source, entry).error, /Renew/);
  assert.match(
    checkSize(path, source, { ...entry, lines: 510 }).error,
    /Renew/,
  );
});

function inspect(text, before = "") {
  return reviewStructure({
    changed: new Map([[path, "M"]]),
    read: (_, old) => (old ? before : text),
  });
}

test("file guidance counts code and retains the inclusive ceiling", () => {
  const file = (count) => "/* note */\n\n" + "render();\n".repeat(count);
  assert.deepEqual(inspect(file(299)).notices, []);
  for (const count of [300, 399]) {
    const { notices, errors } = inspect(file(count));
    assert.match(notices[0], /second responsibility/);
    assert.deepEqual(errors, []);
  }
  for (const count of [400, 500]) {
    const { notices, errors } = inspect(file(count));
    assert.match(notices[0], /Review boundaries/);
    assert.deepEqual(errors, []);
  }
  assert.match(inspect(file(501)).errors[0], /501 code lines/);
});

test("length and depth call for review without forcing extractions", () => {
  const fn = (n) => "function play() {\n" + "run();\n".repeat(n - 2) + "}";
  assert.deepEqual(inspect(fn(40), fn(45)).notices, []);
  assert.deepEqual(inspect(fn(99), fn(99)).notices, []);
  assert.match(inspect(fn(40)).notices[0], /play.*40 body lines/);
  assert.match(inspect(fn(100), fn(99)).notices[0], /Review required/);
  const nested = "function seek(){ if(a) if(b) if(c) if(d) run() }";
  assert.match(inspect(nested).notices[0], /depth 4.*early returns/);
  assert.deepEqual(inspect(nested).errors, []);
});
