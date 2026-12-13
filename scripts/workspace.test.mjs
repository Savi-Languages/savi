import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync, existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";

test("concurrent claims, release, grace period and safe retirement",
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "workspace-test-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const cwd = join(home, "fixture");
    const src = "scripts/workspace.mjs";
    mkdirSync(join(cwd, "scripts"), { recursive: true });
    copyFileSync(new URL("workspace.mjs", import.meta.url), join(cwd, src));
    const env = { ...process.env, USERPROFILE: home, HOME: home };
    for (const key of Object.keys(env)) {
      if (key.startsWith("GIT_")) delete env[key];
    }
    const opts = { cwd, env, encoding: "utf8", stdio: "pipe" };
    const git = (...args) => execFileSync("git", args, opts);
    git("init", "-b", "integration");
    git("config", "user.name", "Savi test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(cwd, ".gitignore"), ".env\nnode_modules/\n");
    git("add", ".");
    git("commit", "-m", "Fixture");
    const cli = (...args) =>
      JSON.parse(execFileSync(process.execPath, [src, ...args], opts));
    const parallel = async (task) => {
      const proc = spawn(process.execPath, [src, "start", task], opts);
      let text = "";
      let err = "";
      proc.stdout.on("data", (b) => { text += b; });
      proc.stderr.on("data", (b) => { err += b; });
      const [code] = await once(proc, "close");
      assert.equal(code, 0, err);
      return JSON.parse(text);
    };
    const jobs = await Promise.all([parallel("one"), parallel("two")]);
    const main = jobs.find((job) => !job.temporary);
    const other = jobs.find((job) => job.temporary);
    assert.equal(main.path, cwd);
    assert.ok(other.path.startsWith(join(home, ".codex", "worktrees")));
    assert.equal(other.parent, main.parent);
    const clean = () => cli("cleanup", "--apply");
    const report = () => clean().reports.find((r) => r.id === other.id);
    assert.equal(report().state, "active");
    assert.throws(() => cli("finish", "unknown"));
    assert.throws(() => cli("start", "../bad"));
    const edit = join(other.path, "work.txt");
    writeFileSync(edit, "local change");
    assert.throws(() => cli("finish", other.id));
    git("-C", other.path, "add", "work.txt");
    git("-C", other.path, "commit", "-m", "Isolated work");
    cli("finish", other.id);
    assert.equal(report().state, "grace period");
    const registry = join(cwd, ".git/savi-workspaces/leases.json");
    const age = () => {
      const items = JSON.parse(readFileSync(registry, "utf8"));
      for (const item of items) {
        if (item.finished) item.finished -= 8 * 86400000;
      }
      writeFileSync(registry, JSON.stringify(items));
    };
    age();
    assert.equal(report().state, "pending integration");
    git("merge", "--ff-only", other.branch);
    const secret = join(other.path, ".env");
    writeFileSync(secret, "local settings");
    assert.equal(report().state, "local or ignored files");
    rmSync(secret);
    writeFileSync(edit, "late change");
    assert.equal(report().state, "outstanding files");
    writeFileSync(edit, "local change");
    git("worktree", "lock", other.path);
    assert.equal(report().state, "locked or unavailable");
    git("worktree", "unlock", other.path);
    mkdirSync(join(other.path, "node_modules"));
    writeFileSync(join(other.path, "node_modules/test"), "retained");
    const preview = cli("cleanup").reports.find((v) => v.id === other.id);
    assert.equal(preview.state, "eligible", JSON.stringify(preview));
    assert.ok(existsSync(other.path));
    const retired = report();
    assert.equal(retired.state, "retired");
    assert.equal(readFileSync(join(retired.savedBuilds,
      "node_modules/test"), "utf8"), "retained");
    assert.ok(!existsSync(other.path));
    git("rev-parse", "--verify", other.branch);
    cli("finish", main.id);
    assert.deepEqual(clean().reports, []);
    writeFileSync(join(cwd, "unfinished"), "keep");
    const snapshot = cli("backup");
    assert.equal(snapshot.worktrees, 1);
    assert.equal(readFileSync(join(snapshot.dest,
      "0/untracked/unfinished"), "utf8"), "keep");
    const parked = cli("start", "independent");
    assert.ok(parked.temporary);
    git("-C", parked.path, "commit", "--allow-empty", "-m", "Local");
    cli("finish", parked.id, "--park");
    age();
    assert.equal(clean().reports[0].state, "retired");
    git("rev-parse", "--verify", parked.branch);
    assert.equal(readFileSync(join(cwd, "unfinished"), "utf8"), "keep");
  });
