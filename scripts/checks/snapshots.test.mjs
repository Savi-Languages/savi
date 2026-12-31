import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditRevisions } from "../verify.mjs";
import { audit, changes } from "./changes.mjs";
import { scanLength } from "./lint-length.mjs";
import { baselinePath } from "./import-cycle-baseline.mjs";
import { fingerprint, policyPath } from "./size-policy.mjs";
import { checkHistory } from "./structure-review.mjs";

const path = "player queue.ts";
const short = "advance();\n".repeat(500);
const long = short + "stop();\n";
const request = {
  path,
  lines: 501,
  category: "state-machine",
  reason: "All transitions use the same clock.",
  verification: "Exercised queue events and timeout recovery.",
  sha256: fingerprint(long),
};

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), "savi-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.hooksPath=" + join(root, "disabled"),
        ...args,
      ],
      { cwd: root, windowsHide: true },
    );
  const write = (file, data) => writeFileSync(join(root, file), data);
  const policy = (...entries) => write(policyPath, JSON.stringify(entries));
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "test snapshot");
  };
  const inspect = (target = "--cached", base = "HEAD") =>
    audit(changes(base, target, root), true);
  const scan = () => scanLength({ root, includeUntracked: true });
  git("init", "-q");
  mkdirSync(join(root, ".github"));
  write(path, short);
  commit();
  return { root, git, write, policy, commit, inspect, scan };
}

test("partial staging checks both source and policy from the index", (t) => {
  const { root, git, write, policy, inspect, scan } = repository(t);
  write(path, long);
  git("add", path);
  policy(request);
  assert.match(inspect().errors[0], /501 code lines/);
  git("add", policyPath);
  assert.deepEqual(inspect().errors, []);
  assert.match(inspect().notices[0], /independent/);
  write(path, long.replace("stop", "seek"));
  assert.match(audit(changes("HEAD", undefined, root)).errors[0], /Renew/);
  assert.match(scan().errors[0], /Renew/);
  assert.deepEqual(inspect().errors, []);
  git("add", path);
  assert.match(inspect().errors[0], /Renew/);
});

test("policy-only edits check unchanged files at each revision", (t) => {
  const { write, policy, commit, inspect, git } = repository(t);
  write(path, long);
  commit();
  policy(request);
  commit();
  assert.match(inspect("HEAD^", "HEAD^^").errors[0], /501 code lines/);
  assert.deepEqual(inspect("HEAD", "HEAD^").errors, []);
  policy();
  git("add", policyPath);
  assert.match(inspect().errors[0], /501 code lines/);
  policy({ ...request, path: "absent.ts" });
  git("add", policyPath);
  assert.match(inspect().errors.join("\n"), /absent.ts: remove/);
  git("rm", "-qf", policyPath);
  assert.throws(() => inspect(), /remove individual entries/);
});

test("renaming or shrinking a file retires its old request", (t) => {
  const { git, write, policy, commit, inspect, scan } = repository(t);
  policy(request);
  write(path, long);
  commit();
  assert.equal(scan().requests.length, 1);
  git("mv", path, "new.ts");
  const { errors } = inspect();
  assert.match(errors.join("\n"), /unused request/);
  assert.match(errors.join("\n"), /new.ts has 501/);
  assert.match(scan().errors.join("\n"), /missing source/);
  write("new.ts", short);
  policy();
  git("add", "-A");
  assert.deepEqual(inspect().errors, []);
  assert.equal(scan().review, 1);
  write("untracked.ts", long);
  assert.match(scan().errors[0], /untracked.ts has 501/);
});

test("intermediate requests cannot disappear before review", (t) => {
  const { root, write, policy, commit } = repository(t);
  policy(request);
  write(path, long);
  commit();
  const addition = changes("HEAD^", "HEAD", root);
  assert.doesNotThrow(() => checkHistory(addition, addition));
  write(path, short);
  policy();
  commit();
  const final = changes("HEAD^^", "HEAD", root);
  assert.deepEqual(audit(final).errors, []);
  assert.throws(() => checkHistory(addition, final), /intermediate/);
  const other = { ...request, sha256: fingerprint(long + "// edited") };
  const next = new Map([[path, other]]);
  assert.throws(() => checkHistory(addition, { ...final, policy: next }));
  const original = { ...final, basePolicy: addition.policy };
  assert.doesNotThrow(() => checkHistory(addition, original));
});

test("changed uppercase extensions include their previous function", (t) => {
  const { write, commit, git, inspect } = repository(t);
  const body = "function run(){\n" + "act();\n".repeat(40) + "}\n";
  write("old.TS", body);
  commit();
  write("old.TS", body + "// same function\n");
  git("add", "old.TS");
  assert.deepEqual(inspect(), { errors: [], notices: [] });
});

test("the legacy cycle list can only shrink", (t) => {
  const { root, git, write, commit, inspect } = repository(t);
  mkdirSync(join(root, "scripts/checks"), { recursive: true });
  const edge = ["a.ts", "b.ts"];
  const stage = (...pairs) => {
    write(baselinePath, JSON.stringify({ "settings/": pairs }));
    git("add", baselinePath);
    return inspect().errors;
  };
  assert.deepEqual(stage(edge), []);
  commit();
  assert.match(stage(edge, ["b.ts", "a.ts"])[0], /another circular/);
  assert.match(stage(["b.ts", "a.ts"])[0], /another circular/);
  assert.match(stage(edge, edge)[0], /another circular/);
  assert.deepEqual(stage(), []);
  git("rm", "-qf", baselinePath);
  assert.match(inspect().errors[0], /even when empty/);
});

test("two compliant parents can produce an oversized merge", (t) => {
  const { root, git, write, commit } = repository(t);
  mkdirSync(join(root, "scripts"));
  write("scripts/verify.mjs", "// introduced\n");
  const shared = "advance();\n".repeat(499);
  write(path, shared);
  commit();
  git("switch", "-qc", "other-change");
  write(path, shared + "stop();\n");
  commit();
  git("switch", "-q", "-");
  write(path, "start();\n" + shared);
  commit();
  git("merge", "-q", "--no-edit", "other-change");
  write(path, short);
  commit();
  const base = "HEAD~3";
  const end = changes(base, "HEAD", root);
  assert.deepEqual(audit(end).errors, []);
  assert.throws(() => auditRevisions(base, "HEAD", "HEAD", root), /501 code/);
});
