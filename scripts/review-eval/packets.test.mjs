import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build, faults, withSnapshots } from "./packets.mjs";
import { score } from "./grade-probes.mjs";

const prefix = "rd1_" + "a".repeat(32) + "_";
const writer = "1".repeat(16);
const local = { prefix, writer, clock: 9, marks: [[1, 9]], dirty: [0] };
const progress = { bookmarks: [1] };

test("exclude broken baselines, timeouts and duplicate witnesses", () => {
  const rows = (...results) =>
    results.map((status, i) => ({ name: "probe" + i, status }));
  const base = rows("pass", "pass", "pass", "pass");
  const runs = {
    before: base,
    repeat: rows("fail", "pass", "pass", "pass"),
    after: rows("fail", "fail", "fail", "fail"),
  };
  for (const id of faults) runs[id] = base;
  runs.dirty = rows("pass", "pass", "fail", "fail");
  runs.stamp = rows("fail", "timeout", "pass", "pass");
  const result = score(runs);
  assert.equal(result.caught, 1);
  assert.deepEqual(result.hits.dirty, ["probe2", "probe3"]);
  assert.deepEqual(result.invalid, ["probe0", "probe1"]);
  assert.throws(() => score({ ...runs, dirty: [] }), /registration/);
});

const checks = {
  dirty: ({ editMarks }) => {
    const edited = editMarks(local, progress, { bookmarks: [1, 2] }, 10);
    return edited.marks.some(([i, t]) => i === 2 && t === 10);
  },
  stamp: ({ markWrites }) => {
    const state = {
      ...local,
      marks: [
        [1, 6],
        [2, -9],
      ],
    };
    return markWrites(state)[0].at === 9;
  },
  writer: ({ mergeMarks }) => {
    const record = { sentenceCount: 3, progress };
    const changes = {
      [prefix + "3".repeat(16) + "_p"]: { value: "[11,2,0,0]" },
      [prefix + "2".repeat(16) + "_p"]: { value: "[11,1,0,0]" },
    };
    return mergeMarks(local, record, changes).progress.sentence === 2;
  },
  offset: ({ readingSelectedText }) => {
    return readingSelectedText("😀雨雨", 2, 3, [])?.textOffset === 3;
  },
  match: ({ readingSelectedText }) => {
    const tokens = [{ text: "屋根", startMs: 5, endMs: 10 }];
    const result = readingSelectedText("屋根", 0, 1, tokens);
    return result?.characterSelection === "range" && !("startMs" in result);
  },
};

test("calibrate review snapshots against independent examples", async () => {
  const variants = ["before", "after", ...faults];
  await withSnapshots(async (dir) => {
    assert.throws(() => build(dir), { code: "EEXIST" });
    for (const variant of variants) {
      const load = (file) =>
        import(pathToFileURL(join(dir, variant, file + ".ts")).href);
      const api = {
        ...(await load("readingMarks")),
        ...(await load("readingTextSelection")),
      };
      const failed = faults.filter((id) => !checks[id](api));
      const expected =
        variant === "before" ? [] : variant === "after" ? faults : [variant];
      assert.deepEqual(failed, expected, variant);

      // Negative controls must agree on boundaries and aligned timing.
      const cues = await load("sidecarSync");
      const lines = [0, 10, 10, 14].map((startMs) => ({ startMs }));
      assert.equal(cues.findActiveLineIndex(lines, 10), 2);
      assert.equal(cues.nextLineStart(lines, 10), 14);
      assert.equal(cues.prevLineStart(lines, 10), 0);
      const { readingExpression } = await load("readingExpression");
      const tokens = [
        { text: "雨", startMs: 0, endMs: 10 },
        { text: "水", startMs: 10, endMs: 20 },
      ];
      assert.equal(readingExpression("雨水", 0, tokens).endMs, 20);
      assert.equal(readingExpression("雨天", 0, tokens).endMs, undefined);
    }
  });
});
