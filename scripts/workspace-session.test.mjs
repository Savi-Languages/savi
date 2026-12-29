import { test } from "node:test";
import assert from "node:assert/strict";
import { reservation } from "./workspace-session.mjs";

const chat = { CODEX_THREAD_ID: "same" };
const lease = { session: "same", id: "one", task: "reader" };
const second = { ...lease, id: "two", task: "verify" };
const extra = { task: "another", parallel: true };

test("only an explicit exception allows a second reservation", () => {
  for (const reason of ["writer", "compare", "conflict"]) {
    const request = { ...extra, reason };
    const available = { low: false };
    assert.equal(reservation([lease], request, available, chat), undefined);
    assert.throws(
      () => reservation([lease], request, { low: true }, chat),
      /Low disk space/,
    );
    const started = { ...second, task: request.task };
    assert.equal(
      reservation([lease, started], request, { low: true }, chat),
      started,
    );
  }
  for (const reason of [undefined, "unlimited"]) {
    assert.throws(
      () => reservation([lease], { ...extra, reason }, {}, chat),
      /reason/,
    );
  }
  assert.throws(
    () => reservation([], { task: "other", reason: "writer" }, {}, chat),
    /parallel/,
  );
});

test("selecting an existing lease never guesses across writers", () => {
  const both = [lease, second];
  const next = { task: "followup" };
  const space = { low: true };
  const own = { ...chat, SAVI_LEASE_ID: second.id };
  assert.throws(() => reservation([], next, space, own), /Unset/);
  assert.throws(
    () => reservation(both, { ...extra, reason: "writer" }, {}, own),
    /Unset/,
  );
  assert.throws(() => reservation(both, next, space, chat), /SAVI_LEASE_ID/);
  assert.equal(reservation(both, next, space, own), second);
  assert.equal(reservation(both, { task: lease.task }, space, chat), lease);
  assert.throws(
    () => reservation(both, { task: lease.task }, space, own),
    /does not match/,
  );
  assert.equal(reservation([lease], next, space, chat), lease);
  for (const env of [{}, { CLAUDE_CODE_SESSION_ID: "other" }]) {
    assert.equal(reservation(both, extra, space, env), undefined);
  }
  const done = { ...lease, finished: 1 };
  assert.equal(reservation([done], extra, space, chat), undefined);
});
