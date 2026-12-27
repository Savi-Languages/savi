import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { evidence, reviewed } from "./pr-evidence.mjs";

const head = "a".repeat(40);
const old = "b".repeat(40);
const pr = {
  author: { login: "Author" },
  headRefOid: head,
  lastEditedAt: null,
  writers: {
    nodes: [{ fullDatabaseId: "5000000001", state: "APPROVED" }],
    pageInfo: { hasNextPage: false },
  },
};
const url = "https://github.com/user-attachments/assets/";
const body = [
  "Tested commit: " + head,
  "Feature video: " + url + "e658a1f4-371d-43bf-8410-58fada54f430",
  "Scope: Web, offline playback",
  "Checks: pnpm test:mobile passed",
  "Compatibility: Local playback still works",
].join("\n");

test("evidence belongs to this revision and has a scope", () => {
  assert.deepEqual(evidence(body.replaceAll("\n", "\r\n"), head), []);
  for (const bad of [
    null,
    body.replace(head, old),
    body.replace("e658a1f4", "--------"),
    body.replace("github.com/", "github.com.example.org/"),
    body.replace("Web, offline playback", "<!-- pending -->"),
    body.replace("pnpm test:mobile passed", "TBD"),
    body.replace("Local playback still works", "N/A"),
    body + "\nTested commit: " + old,
  ])
    assert.ok(evidence(bad, head).length);
});

const approval = {
  id: 5000000001,
  user: { id: 2, type: "User", login: "Reviewer" },
  submitted_at: "2026-01-01T00:00:00Z",
  commit_id: head,
  state: "APPROVED",
};

test("only a current independent approval counts", () => {
  assert.ok(reviewed(pr, [approval, { state: "COMMENTED" }]));
  for (const change of [
    { commit_id: old },
    { user: { id: 1, type: "User", login: "author" } },
    { user: { id: 2, type: "Bot", login: "Robot" } },
    { submitted_at: null },
    { state: "DISMISSED" },
  ])
    assert.ok(!reviewed(pr, [{ ...approval, ...change }]));
  const block = {
    ...approval,
    state: "CHANGES_REQUESTED",
    submitted_at: "2026-01-02T00:00:00Z",
  };
  assert.ok(!reviewed(pr, [block, approval]));
  assert.ok(
    !reviewed(pr, [approval, { ...block, user: { ...block.user, id: 3 } }]),
  );
  assert.ok(
    reviewed(pr, [
      block,
      { ...approval, submitted_at: "2026-01-03T00:00:00Z" },
    ]),
  );
});

test("editing evidence invalidates approval, discussion does not", () => {
  const later = "2026-01-02T00:00:00Z";
  const edited = { ...pr, lastEditedAt: later };
  const discussion = { ...pr, updatedAt: later };
  assert.ok(reviewed(discussion, [approval, { state: "COMMENTED" }]));
  assert.ok(!reviewed(edited, [approval]));
  assert.ok(!reviewed(edited, [{ ...approval, submitted_at: later }]));
  const fresh = { ...approval, submitted_at: "2026-01-03T00:00:00Z" };
  assert.ok(reviewed(edited, [fresh]));
  for (const lastEditedAt of [undefined, "invalid"]) {
    assert.ok(!reviewed({ ...pr, lastEditedAt }, [fresh]));
  }
});

test("a read-only review cannot refresh an old writer approval", () => {
  const edited = { ...pr, lastEditedAt: "2026-01-02T00:00:00Z" };
  const reader = {
    ...approval,
    id: 101,
    user: { id: 3, type: "User", login: "Reader" },
    submitted_at: "2026-01-03T00:00:00Z",
  };
  assert.ok(!reviewed(edited, [approval, reader]));
  const fresh = { ...approval, submitted_at: reader.submitted_at };
  assert.ok(reviewed(edited, [fresh, reader]));
  for (const writers of [
    null,
    { ...pr.writers, pageInfo: { hasNextPage: true } },
    { ...pr.writers, nodes: [] },
  ]) {
    assert.ok(!reviewed({ ...edited, writers }, [fresh]));
  }
});

function workflow(name) {
  const path = "../.github/workflows/" + name + ".yml";
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("retargeting a ready PR checks the new proposed merge", () => {
  const checks = workflow("preflight");
  assert.match(checks, /if: github\.event\.pull_request\.draft == false/);
  assert.match(checks, /pull_request:\s+types: \[.*\bedited\b/);
});

test("verification reads the policy from protected main", () => {
  const verify = workflow("pr-verification");
  assert.match(verify, /ref: refs\/heads\/main/);
  assert.match(verify, /lastEditedAt/);
  assert.match(verify, /latestOpinionatedReviews\([^)]*writersOnly: true/);
  assert.doesNotMatch(verify, /ref: .*pull_request\.(head|base)/);
});

test("check live PR and paginated reviews at the triggering head", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "pr-verify-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const reviews = join(tmp, "reviews.json");
  const details = join(tmp, "pr.json");
  writeFileSync(details, JSON.stringify({ ...pr, body }));
  writeFileSync(reviews, JSON.stringify([[], [approval]]));
  function run(sha) {
    const cli = fileURLToPath(new URL("./pr-evidence.mjs", import.meta.url));
    return spawnSync(process.execPath, [cli, details, reviews, sha], {
      encoding: "utf8",
      windowsHide: true,
    });
  }
  const ok = run(head);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(run(old).stderr, /head changed/);
  const lastEditedAt = "2026-01-02T00:00:00Z";
  writeFileSync(details, JSON.stringify({ ...pr, body, lastEditedAt }));
  assert.match(run(head).stderr, /get approval/);
  writeFileSync(details, JSON.stringify({ ...pr, body }));
  writeFileSync(reviews, "[[]]");
  assert.match(run(head).stderr, /get approval/);
});

const windowPR = {
  ...pr,
  author: { login: "Gentle-mann", databaseId: 66851229 },
  number: 103,
  headRepository: { databaseId: 1264800895 },
  baseRepository: { databaseId: 1264800895 },
  baseRefName: "main",
  state: "OPEN",
  isDraft: false,
  writers: { nodes: [], pageInfo: { hasNextPage: false } },
  reviewDecision: "REVIEW_REQUIRED",
};
const start = Date.parse("2026-12-24T17:45:00Z");
const end = Date.parse("2026-12-31T17:45:00Z");

test("temporary review window is closed outside the seven days", () => {
  assert.equal(end - start, 7 * 86400000);
  for (const now of [start, end - 1]) {
    assert.ok(reviewed(windowPR, [], { now, install: true }));
    assert.ok(reviewed({ ...windowPR, number: 102 }, [], { now }));
  }
  for (const now of [start - 1, end, NaN, Infinity]) {
    assert.ok(!reviewed(windowPR, [], { now }));
    assert.ok(!reviewed(windowPR, [], { now, install: true }));
  }
  const fresh = {
    ...windowPR,
    writers: pr.writers,
    reviewDecision: "APPROVED",
  };
  assert.ok(reviewed(fresh, [approval], { now: end, install: true }));
  assert.ok(
    !reviewed({ ...fresh, reviewDecision: "REVIEW_REQUIRED" }, [approval], {
      now: end,
      install: true,
    }),
  );
});

test("relief is only for the named account on same-repository main PRs", () => {
  for (const change of [
    { author: { login: "Gentle-mann", databaseId: 1 } },
    { author: { login: "Other", databaseId: 66851229 } },
    { author: { login: "Gentle-mann" } },
    { baseRepository: { databaseId: 1 } },
    { headRepository: { databaseId: 1 } },
    { headRepository: null },
    { baseRefName: "dev" },
    { state: "CLOSED" },
    { isDraft: true },
    { reviewDecision: undefined },
    { reviewDecision: null },
    { reviewDecision: "CHANGES_REQUESTED" },
    { writers: { pageInfo: { hasNextPage: false } } },
    {
      writers: {
        nodes: [{ state: "CHANGES_REQUESTED" }],
        pageInfo: { hasNextPage: false },
      },
    },
    { writers: { nodes: [], pageInfo: { hasNextPage: true } } },
    { lastEditedAt: "broken" },
  ])
    assert.ok(!reviewed({ ...windowPR, ...change }, [], { now: start }));
  const block = { ...approval, state: "CHANGES_REQUESTED" };
  assert.ok(
    !reviewed(windowPR, [block, { state: "COMMENTED" }], { now: start }),
  );
  assert.ok(
    !reviewed({ ...windowPR, number: 104 }, [], { now: start, install: true }),
  );
});

test("objections must clear on both live snapshots", () => {
  const objection = { ...approval, state: "CHANGES_REQUESTED" };
  const dismissed = { ...objection, state: "DISMISSED" };
  const stale = {
    ...windowPR,
    writers: {
      nodes: [objection],
      pageInfo: { hasNextPage: false },
    },
  };
  const reviews = [objection, dismissed];
  assert.ok(!reviewed(stale, reviews, { now: start }));
  assert.ok(!reviewed(windowPR, [objection], { now: start }));
  assert.ok(reviewed(windowPR, reviews, { now: start }));
});

test("installed CLI checks evidence and the event head during relief", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pr-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const details = join(dir, "pr.json");
  const reviews = join(dir, "reviews.json");
  const clock = join(dir, "clock.cjs");
  const cli = fileURLToPath(new URL("./pr-evidence.mjs", import.meta.url));
  writeFileSync(reviews, "[[]]");
  function run({ now = start, event = head, change = {} } = {}) {
    writeFileSync(clock, "Date.now = () => " + now);
    writeFileSync(details, JSON.stringify({ ...windowPR, body, ...change }));
    const args = ["--require", clock, cli, details, reviews, event];
    return spawnSync(process.execPath, args, {
      env: { ...process.env, SAVI_INSTALL_POLICY: "1" },
      encoding: "utf8",
      windowsHide: true,
    });
  }
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(run({ now: end }).stderr, /get approval/);
  assert.match(run({ event: old }).stderr, /head changed/);
  assert.match(run({ change: { number: 104 } }).stderr, /get approval/);
  const stale = body.replace(head, old);
  assert.match(run({ change: { body: stale } }).stderr, /Tested commit/);
  assert.match(run({ change: { body: "" } }).stderr, /video/);
});

test("the installer remains pinned to the approved repository and blob", () => {
  const verify = workflow("pr-verification");
  assert.ok(verify.includes('test "$PR" = 103'));
  assert.ok(verify.includes("1455ab71d29a2aec7e9cebdf720a18cb6f890d78"));
  assert.ok(verify.includes("Savi-Languages/savi"));
  assert.match(verify, /headRepository \{ databaseId \}/);
  assert.match(verify, /baseRepository \{ databaseId \}/);
  const policy = readFileSync(
    new URL("./pr-evidence.mjs", import.meta.url),
    "utf8",
  );
  const hash = spawnSync("git", ["hash-object", "--stdin"], {
    input: policy.replaceAll("\r\n", "\n"),
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(hash.status, 0);
  assert.ok(verify.includes("blob=" + hash.stdout.trim()));
  assert.match(verify, /git hash-object/);
  assert.ok(verify.includes("SAVI_INSTALL_POLICY=1"));
});
