import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";

test(
  "concurrent claims, release, " + "grace period and safe retirement",
  async (t) => {
    const home = mkdtempSync(
      join(realpathSync.native(tmpdir()), "workspace-test-"),
    );
    t.after(() => {
      assert.equal(resolve(home, ".."), realpathSync.native(tmpdir()));
      assert.equal(
        realpathSync.native(home),
        join(realpathSync.native(tmpdir()), basename(home)),
      );
      rmSync(home, { recursive: true });
    });
    const cwd = join(home, "fixture");
    const src = "scripts/workspace.mjs";
    mkdirSync(join(cwd, "scripts"), { recursive: true });
    for (const file of ["workspace.mjs", "workspace-inspection.mjs"]) {
      copyFileSync(new URL(file, import.meta.url), join(cwd, "scripts", file));
    }
    const env = { ...process.env, USERPROFILE: home, HOME: home };
    for (const key of Object.keys(env)) {
      if (key.startsWith("GIT_")) delete env[key];
    }
    const opts = { cwd, env, encoding: "utf8", stdio: "pipe" };
    const git = (...args) => execFileSync("git", args, opts);
    git("init", "-b", "integration");
    git("config", "user.name", "Savi test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(cwd, ".gitignore"), ".env\nnode_modules\n");
    git("add", ".");
    git("commit", "-m", "Fixture");
    const cli = (...args) =>
      JSON.parse(execFileSync(process.execPath, [src, ...args], opts));
    const parallel = async (task) => {
      const proc = spawn(process.execPath, [src, "start", task], opts);
      let text = "";
      let err = "";
      proc.stdout.on("data", (b) => {
        text += b;
      });
      proc.stderr.on("data", (b) => {
        err += b;
      });
      const [code] = await once(proc, "close");
      assert.equal(code, 0, err);
      return JSON.parse(text);
    };
    const jobs = await Promise.all([parallel("one"), parallel("two")]);
    const main = jobs.find((job) => !job.temporary);
    const other = jobs.find((job) => job.temporary);
    assert.equal(realpathSync.native(main.path), realpathSync.native(cwd));
    const expectedRoot = join(realpathSync.native(home), ".codex", "worktrees");
    assert.ok(realpathSync.native(other.path).startsWith(expectedRoot));
    assert.equal(other.parent, main.parent);
    assert.ok(Math.abs(other.port - main.port) >= 6);
    const clean = () => cli("cleanup", "--apply");
    const review = cli("start", "readonly", "--parallel");
    const released = cli("finish", review.id);
    assert.equal(released.cleanup.state, "retired");
    assert.ok(!existsSync(review.path));
    git("rev-parse", "--verify", review.branch);
    assert.equal(typeof released.disk.freeBytes, "number");
    const report = () => clean().reports.find((r) => r.id === other.id);
    const archive = join(home, "released.json");
    const fromList = (...extra) =>
      cli("cleanup", ...extra, "--archive-released", archive).reports.find(
        (v) => v.id === other.id,
      );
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
    copyFileSync(registry, archive);
    assert.equal(fromList().state, "eligible");
    assert.ok(existsSync(other.path));
    const current = git("-C", other.path, "rev-parse", "HEAD").trim();
    const pinned = "refs/savi/finished/" + other.id;
    git("update-ref", pinned, main.parent);
    assert.equal(fromList("--apply").state, "branch or saved commit changed");
    assert.ok(existsSync(other.path));
    git("update-ref", pinned, current);
    const age = () => {
      const items = JSON.parse(readFileSync(registry, "utf8"));
      for (const item of items) {
        if (item.finished) item.finished -= 13 * 3600000;
      }
      writeFileSync(registry, JSON.stringify(items));
    };
    age();
    assert.equal(report().state, "pending integration");
    assert.equal(fromList("--apply").state, "excluded");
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
    const borrower = cli("start", "linked", "--parallel");
    const shared = join(other.path, "node_modules");
    const link = join(borrower.path, "node_modules");
    symlinkSync(shared, link, "junction");
    assert.equal(report().state, "in use by another checkout");
    assert.equal(readFileSync(join(link, "test"), "utf8"), "retained");
    const closed = cli("finish", borrower.id);
    assert.equal(closed.cleanup.state, "retired");
    assert.equal(readFileSync(join(shared, "test"), "utf8"), "retained");
    assert.ok(existsSync(join(closed.cleanup.savedBuilds, "node_modules")));
    const preview = cli("cleanup").reports.find((v) => v.id === other.id);
    assert.equal(preview.state, "eligible", JSON.stringify(preview));
    assert.ok(existsSync(other.path));
    const retired = report();
    assert.equal(retired.state, "retired");
    assert.equal(
      readFileSync(join(retired.savedBuilds, "node_modules/test"), "utf8"),
      "retained",
    );
    assert.ok(!existsSync(other.path));
    git("rev-parse", "--verify", other.branch);
    cli("finish", main.id);
    assert.deepEqual(clean().reports, []);
    writeFileSync(join(cwd, "unfinished"), "keep");
    const snapshot = cli("backup");
    assert.equal(snapshot.worktrees, 1);
    assert.equal(
      readFileSync(join(snapshot.dest, "0/untracked/unfinished"), "utf8"),
      "keep",
    );
    const parked = cli("start", "independent");
    assert.ok(parked.temporary);
    git("-C", parked.path, "commit", "--allow-empty", "-m", "Local");
    cli("finish", parked.id, "--park");
    assert.equal(clean().reports[0].state, "grace period");
    age();
    assert.equal(clean().reports[0].state, "retired");
    git("rev-parse", "--verify", parked.branch);
    assert.equal(readFileSync(join(cwd, "unfinished"), "utf8"), "keep");
    const survivor = cli("start", "concurrent");
    const task = cli("start", "archived");
    git("-C", task.path, "commit", "--allow-empty", "-m", "Saved work");
    cli("finish", task.id);
    copyFileSync(registry, archive);
    const archived = cli("cleanup", "--apply", "--archive-released", archive);
    assert.deepEqual(
      archived.reports.map((v) => v.state),
      ["excluded", "retired"],
    );
    assert.ok(existsSync(survivor.path));
    git("rev-parse", "--verify", task.branch);
    git("rev-parse", "--verify", "refs/savi/finished/" + task.id);
    assert.equal(cli("finish", survivor.id).cleanup.state, "retired");
    const stale = cli("start", "stale");
    git("-C", stale.path, "commit", "--allow-empty", "-m", "Park later");
    cli("finish", stale.id);
    copyFileSync(registry, archive);
    git("worktree", "remove", stale.path);
    const old = cli("cleanup", "--apply", "--archive-released", archive);
    assert.equal(old.reports[0].state, "reconciled");
    git("rev-parse", "--verify", stale.branch);
    assert.deepEqual(cli("status").reports, []);
  },
);
