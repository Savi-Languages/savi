import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { validate, checkCaches, ports } from "./guard.mjs";
import { install } from "./install-hooks.mjs";

const item = { id: "abc", branch: "one", session: "owner", port: 28000 };
test("commands cannot claim a changed, parked or foreign lease", () => {
  const check = (i, env = {}, path = "root") =>
    validate([i], path, "root", "one", env);
  assert.equal(check(item, { CODEX_THREAD_ID: "owner" }), item);
  assert.throws(() => check({ ...item, finished: 1 }));
  assert.throws(() => check({ ...item, branch: "two" }));
  assert.throws(() => check(item, { SAVI_LEASE_ID: "other" }));
  assert.throws(() => check(item, { CLAUDE_CODE_SESSION_ID: "another" }));
  assert.throws(() => check(item, {}, "elsewhere"));
});
test("service overrides cannot silently collide", () => {
  assert.deepEqual(ports(item, {}), {
    web: 28000,
    cloud: 28001,
    qa: 28002,
    desktop: 28003,
    mobile: 28004,
    hmr: 28005,
  });
  assert.throws(() => ports(item, { SAVI_CLOUD_PORT: "28002" }));
  assert.throws(() => ports(item, { SAVI_WEB_PORT: "bad" }));
  const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  assert.match(
    read("apps/web/playwright.config.ts"),
    /reuseExistingServer:\s*false/,
  );
  assert.match(read("scripts/dev-local.sh"), /occupied.*\n\s*exit 1/);
});
function fixture(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "savi-guards-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}
test("reject borrowed dependencies and outputs before a build", (t) => {
  const top = fixture(t);
  const root = join(top, "root");
  mkdirSync(root);
  checkCaches(root, {});
  assert.throws(() => checkCaches(root, { CARGO_TARGET_DIR: top }));
  symlinkSync(top, join(root, "node_modules"), "junction");
  assert.throws(() => checkCaches(root, {}), /Shared writable/);
});
test("install once without replacing developer hooks", (t) => {
  const root = fixture(t);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  execFileSync("git", ["init", "-q", "-b", "test"], { cwd: root, env });
  install(root);
  const path = join(root, ".git/hooks/pre-commit");
  assert.match(readFileSync(path, "utf8"), /verify.mjs --staged/);
  writeFileSync(path, "existing");
  install(root);
  assert.equal(readFileSync(path, "utf8"), "existing");
});

test("Playwright workers can parse ports with forced terminal colors", () => {
  const env = { ...process.env, FORCE_COLOR: "1", SAVI_QA_PORT: "45678" };
  delete env.NO_COLOR;
  const output = execFileSync(process.execPath, ["scripts/guard.mjs", "qa"], {
    encoding: "utf8",
    env,
    windowsHide: true,
  });
  assert.equal(output.trim(), "45678");
});
