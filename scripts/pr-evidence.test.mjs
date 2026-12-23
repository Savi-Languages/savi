import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { evidence, reviewed } from "./pr-evidence.mjs";

const head = "a".repeat(40);
const old = "b".repeat(40);
const pr = { user: { id: 1 }, head: { sha: head } };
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
  user: { id: 2, type: "User" },
  submitted_at: "2026-01-01T00:00:00Z",
  commit_id: head,
  state: "APPROVED",
};

test("only a current independent approval counts", () => {
  assert.ok(reviewed(pr, [approval, { state: "COMMENTED" }]));
  for (const change of [
    { commit_id: old },
    { user: { id: 1, type: "User" } },
    { user: { id: 2, type: "Bot" } },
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
    !reviewed(pr, [approval, { ...block, user: { id: 3, type: "User" } }]),
  );
  assert.ok(
    reviewed(pr, [
      block,
      { ...approval, submitted_at: "2026-01-03T00:00:00Z" },
    ]),
  );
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
  writeFileSync(reviews, "[[]]");
  assert.match(run(head).stderr, /get approval/);
});
