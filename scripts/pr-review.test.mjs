// node --test scripts/pr-review.test.mjs
//
// Blackbox: builds a bare "origin" whose refs/pull/N/head refs stand in for
// GitHub PRs, clones it, and drives the script the way `pnpm pr-review` does.
// asbplayer carries an identical copy of the script, so this covers it too.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "pr-review.mjs");

// Isolated from the developer's git config; commits need an identity. An empty
// file rather than /dev/null, which Windows does not have.
const emptyConfig = join(
  mkdtempSync(join(tmpdir(), "pr-review-config-")),
  "gitconfig",
);
writeFileSync(emptyConfig, "");
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function run(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

function commit(cwd, file, content) {
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "--quiet", "-m", `${file}: ${content}`);
  return git(cwd, "rev-parse", "HEAD");
}

/**
 * origin with main + PRs #7 (clean), #8 (conflicts with main); a clone "proj"
 * of it.
 */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pr-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "clone", "--quiet", origin, seed);
  git(seed, "checkout", "--quiet", "-b", "main");
  commit(seed, "shared.txt", "base");
  git(seed, "push", "--quiet", "origin", "main");

  git(seed, "checkout", "--quiet", "-b", "feature");
  const pr7 = commit(seed, "feature.txt", "pr7");
  git(seed, "push", "--quiet", "origin", "feature:refs/pull/7/head");
  git(seed, "checkout", "--quiet", "-b", "clash", "main");
  commit(seed, "shared.txt", "pr8");
  git(seed, "push", "--quiet", "origin", "clash:refs/pull/8/head");

  const proj = join(root, "proj");
  git(root, "clone", "--quiet", origin, proj);

  // main moves on after the clone: setup must fast-forward local main to it.
  git(seed, "checkout", "--quiet", "main");
  const mainTip = commit(seed, "shared.txt", "main moved");
  git(seed, "push", "--quiet", "origin", "main");
  return { root, proj, pr7, mainTip };
}

test("setup previews the PR merged into an up-to-date main", (t) => {
  const { root, proj, pr7, mainTip } = fixture(t);
  const r = run(proj, "setup", "7");
  assert.equal(r.status, 0, r.stderr);

  assert.equal(git(proj, "rev-parse", "main"), mainTip);
  assert.equal(
    readFileSync(join(proj, "shared.txt"), "utf8"),
    "main moved",
    "main's checkout moved too",
  );

  const wt = join(root, "proj-preview-pr-7");
  assert.equal(git(wt, "branch", "--show-current"), "preview-pr-7");
  assert.equal(git(wt, "rev-parse", "HEAD^1"), mainTip);
  assert.equal(git(wt, "rev-parse", "HEAD^2"), pr7);
  assert.equal(readFileSync(join(wt, "feature.txt"), "utf8"), "pr7");
  // No upstream, so a bare `git push` from the preview cannot target main.
  assert.equal(
    spawnSync("git", ["rev-parse", "@{u}"], { cwd: wt, env }).status,
    128,
  );
});

test("setup refuses to clobber an existing preview", (t) => {
  const { proj } = fixture(t);
  assert.equal(run(proj, "setup", "7").status, 0);
  const again = run(proj, "setup", "7");
  assert.equal(again.status, 2);
  assert.match(again.stderr, /pr-review:clean 7/);
});

test("a conflicting PR is left mid-merge for resolution", (t) => {
  const { root, proj } = fixture(t);
  const r = run(proj, "setup", "8");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /shared\.txt/);
  const wt = join(root, "proj-preview-pr-8");
  assert.equal(git(wt, "diff", "--name-only", "--diff-filter=U"), "shared.txt");
});

test("an unknown PR fails without leaving anything behind", (t) => {
  const { root, proj } = fixture(t);
  const r = run(proj, "setup", "99");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /could not fetch PR #99/);
  assert.equal(existsSync(join(root, "proj-preview-pr-99")), false);
  assert.equal(git(proj, "branch", "--list", "preview-pr-99"), "");
});

test(
  "clean <N> removes only that preview; " + "bare clean removes the rest",
  (t) => {
    const { root, proj } = fixture(t);
    run(proj, "setup", "7");
    run(proj, "setup", "8");
    git(proj, "branch", "previewer"); // shares the word, not the prefix
    git(proj, "branch", "preview-pr-70"); // a branch with no worktree

    const one = run(proj, "clean", "7");
    assert.equal(one.status, 0, one.stderr);
    assert.equal(existsSync(join(root, "proj-preview-pr-7")), false);
    assert.equal(existsSync(join(root, "proj-preview-pr-8")), true);
    assert.equal(git(proj, "branch", "--list", "preview-pr-7"), "");
    assert.notEqual(git(proj, "branch", "--list", "preview-pr-70"), "");

    // A preview whose directory was deleted by hand still gets its branch
    // removed.
    rmSync(join(root, "proj-preview-pr-8"), { recursive: true, force: true });

    const all = run(proj, "clean");
    assert.equal(all.status, 0, all.stderr);
    assert.equal(git(proj, "branch", "--list", "preview-pr-*"), "");
    assert.notEqual(git(proj, "branch", "--list", "previewer"), "");
    assert.equal(git(proj, "worktree", "list").split("\n").length, 1);

    assert.match(run(proj, "clean").stdout, /No PR previews to clean/);
  },
);

// Windows refuses to delete a directory that is any process's working
// directory — here the script's own, and in real use the shell's and pnpm's
// too — so there a preview can only be cleaned from outside it.
test(
  "clean can remove the preview it is run from",
  {
    skip:
      process.platform === "win32" &&
      "Windows cannot delete a process's working directory",
  },
  (t) => {
    const { root, proj } = fixture(t);
    run(proj, "setup", "7");
    const wt = join(root, "proj-preview-pr-7");
    const r = run(wt, "clean", "7");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(wt), false);
    assert.equal(git(proj, "branch", "--list", "preview-pr-7"), "");
  },
);

test("bad arguments print usage", (t) => {
  const { proj } = fixture(t);
  for (const args of [
    ["setup"],
    ["setup", "abc"],
    ["clean", "7", "8"],
    ["nope"],
  ]) {
    assert.equal(run(proj, ...args).status, 2, args.join(" "));
  }
});
