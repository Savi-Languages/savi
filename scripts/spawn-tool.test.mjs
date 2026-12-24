// node --test scripts/spawn-tool.test.mjs
//
// Covers the two pure decisions: how an argument is quoted for cmd.exe, and
// whether a resolved program needs a shell at all. The spawn itself is left to
// the dev scripts that exercise it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { needsShell, quoteForCmd, resolveTool } from "./spawn-tool.mjs";

test("only .cmd and .bat need a shell, and only on Windows", () => {
  assert.equal(needsShell("C:\\p\\pnpm.cmd", "win32"), true);
  assert.equal(needsShell("C:\\p\\thing.BAT", "win32"), true);
  assert.equal(needsShell("C:\\p\\cargo.exe", "win32"), false);
  // A POSIX file merely named like one is still not a Windows shim.
  assert.equal(needsShell("/usr/bin/pnpm.cmd", "darwin"), false);
});

test("ordinary arguments are passed through untouched", () => {
  for (const arg of [
    "--filter",
    "@savi/desktop",
    "tauri",
    "build",
    "--bundles=dmg",
  ]) {
    assert.equal(quoteForCmd(arg), arg);
  }
});

test("arguments with spaces are quoted, which is the whole point", () => {
  // This is the case the old `shell: true` warning was about: unquoted, cmd.exe
  // re-splits it into two arguments.
  assert.equal(quoteForCmd("--target aarch64"), '"--target aarch64"');
  assert.equal(quoteForCmd("C:\\Program Files\\x"), '"C:\\Program Files\\x"');
});

test("cmd.exe metacharacters are quoted rather than interpreted", () => {
  for (const arg of ["a&b", "a|b", "a>b", "a^b", "a%PATH%b", "a!b"]) {
    assert.equal(quoteForCmd(arg), `"${arg}"`);
  }
});

test("embedded quotes survive, and so do the backslashes before them", () => {
  assert.equal(quoteForCmd('say "hi"'), '"say \\"hi\\""');
});

test(
  "a trailing backslash is doubled " +
    "only once quotes are actually " +
    "added",
  () => {
    // Unquoted there is no closing quote for it to escape, so it is left alone.
    assert.equal(quoteForCmd("C:\\dir\\"), "C:\\dir\\");
    // Quoted — here because of the space — it would swallow the closing quote.
    assert.equal(
      quoteForCmd("C:\\Program Files\\dir\\"),
      '"C:\\Program Files\\dir\\\\"',
    );
  },
);

test("an empty argument stays an argument", () => {
  assert.equal(quoteForCmd(""), '""');
});

test("off Windows a command is used exactly as given", () => {
  assert.equal(
    resolveTool("pnpm", { platform: "darwin", env: { PATH: "/usr/bin" } }),
    "pnpm",
  );
});

test("a path-ish command is never rewritten", () => {
  const explicit = "C:\\tools\\pnpm.cmd";
  assert.equal(resolveTool(explicit, { platform: "win32", env: {} }), explicit);
});

test("an unresolvable command falls back to the bare name", () => {
  // Left for spawn to fail on by name, rather than guessed into a wrong shim.
  assert.equal(
    resolveTool("nope", { platform: "win32", env: { PATH: "" } }),
    "nope",
  );
});
