import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requireSuccess } from "./soak-success.mjs";

const env = {
  SOAK_JOB: "Soak preflight",
  SOAK_RESULT: "success",
  GITHUB_RUN_ID: "41",
  GITHUB_RUN_ATTEMPT: "2",
  HEAD_SHA: "a".repeat(40),
};
const ok = {
  name: env.SOAK_JOB,
  head_sha: env.HEAD_SHA,
  run_id: 41,
  run_attempt: 2,
  status: "completed",
  conclusion: "success",
};

function pages(...jobs) {
  return jobs.map((job) => ({ total_count: jobs.length, jobs: [job] }));
}

test("accept only literal success from both sources", () => {
  assert.match(requireSuccess(pages(ok), env), /succeeded/);
  for (const value of [
    "skipped",
    "neutral",
    "cancelled",
    "failure",
    "timed_out",
    "action_required",
    "stale",
    "startup_failure",
    "SUCCESS",
    null,
    undefined,
  ]) {
    const reported = { ...env, SOAK_RESULT: value };
    assert.throws(() => requireSuccess(pages(ok), reported), /reported/);
    const raw = { ...ok, conclusion: value };
    assert.throws(() => requireSuccess(pages(raw), env), /conclusion/);
  }
});

test("pick the latest execution within the run across pages", () => {
  const reused = { ...ok, run_attempt: 1 };
  const other = { ...ok, name: "Other job", conclusion: "skipped" };
  const failed = { ...ok, conclusion: "failure" };
  assert.match(requireSuccess(pages(other, reused), env), /attempt 1/);
  assert.throws(() => requireSuccess(pages(failed, reused), env), /failure/);
  const initial = { ...failed, run_attempt: 1 };
  assert.match(requireSuccess(pages(initial, ok), env), /attempt 2/);
});

test("reject incomplete, ambiguous or unrelated results", () => {
  for (const input of [
    [],
    pages(ok, ok),
    pages({ ...ok, status: "in_progress" }),
    pages({ ...ok, head_sha: "b".repeat(40) }),
    pages({ ...ok, run_id: 42 }),
    pages({ ...ok, run_attempt: 3 }),
    pages({ ...ok, run_attempt: undefined }),
    pages({ ...ok, name: ok.name + " / Require success" }),
    [{ total_count: 2, jobs: [ok] }],
  ]) {
    assert.throws(() => requireSuccess(input, env));
  }
  assert.throws(() => requireSuccess(pages(ok), {}), /metadata/);
});

function workflow(file) {
  const path = new URL(`../.github/workflows/${file}.yml`, import.meta.url);
  return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
}

test("both required jobs have unconditional success guards", () => {
  for (const [file, id, name] of [
    ["preflight", "checks", "Soak preflight"],
    ["pr-verification", "evidence", "Soak evidence and approval"],
  ]) {
    const source = workflow(file);
    assert.ok(source.includes(`  ${id}:\n    name: ${name}\n`));
    assert.match(source, /- ready_for_review/);
    assert.match(source, /- converted_to_draft/);
    const guard = source.split("\n  require-success:\n")[1];
    assert.ok(guard.includes(`    needs: ${id}\n`));
    assert.ok(guard.includes("    if: ${{ always() }}\n"));
    assert.ok(guard.includes("uses: ./.github/workflows/soak-success.yml"));
    assert.ok(guard.includes(`      job: ${name}\n`));
    assert.ok(guard.includes(`result: \${{ needs.${id}.result }}\n`));
  }
  const verifier = workflow("soak-success");
  assert.match(verifier, /ref: refs\/heads\/main/);
  assert.match(verifier, /persist-credentials: false/);
  assert.match(verifier, /git hash-object "\$file"/);
  assert.match(verifier, /--paginate --slurp .*jobs\?filter=all/);
  assert.match(verifier, /run: node scripts\/soak-success\.mjs/);
  assert.doesNotMatch(verifier, /: write|continue-on-error|\bif:/);
});
