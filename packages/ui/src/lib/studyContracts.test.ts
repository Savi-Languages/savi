import { describe, expect, it } from "vitest";
import type { ApiClient } from "./api";
import {
  createSkipTarget,
  getCondensedPlayback,
  loadCondensedPlayback,
  resetCondensedPlayback,
  setCondensedPlayback,
} from "./condensedPlayback";
import { emptyReadingProgress } from "./reading";
import { editMarks, mergeMarks, type ReadingMarks } from "./readingMarks";
import { readingSelectedText } from "./readingTextSelection";
import { prevLineStart } from "./sidecarSync";

describe("Study contracts", () => {
  it("matches a linear skip rule across gap and seek boundaries", () => {
    const lines = [
      { startMs: 7000, endMs: 9000 },
      { startMs: 1000, endMs: 3000 },
      { startMs: 1500, endMs: 1650 },
      { startMs: 4200, endMs: 5000 },
      { startMs: 10500, endMs: 11500 },
    ];
    const original = structuredClone(lines);
    const target = createSkipTarget(lines);
    expect(lines).toEqual(original);

    // The next start and furthest prior end suffice, even for nested cues.
    for (let t = 0; t <= 12000; t += 25) {
      const future = lines.filter((l) => l.startMs > t);
      const prior = lines.filter((l) => l.startMs <= t);
      const start = Math.min(...future.map((l) => l.startMs));
      const end = Math.max(...prior.map((l) => l.endMs));
      const skip =
        t >= end && start - end > 1200 && start - t > 100 && future.length;
      expect(target(t), "time " + t).toBe(skip ? start : null);
    }
  });

  it("respects the latest choice when saves finish backwards", async () => {
    const writes: (() => void)[] = [];
    const api = {
      putSetting: () => new Promise<void>((done) => writes.push(done)),
    } as unknown as ApiClient;
    resetCondensedPlayback();
    try {
      setCondensedPlayback(api, true);
      setCondensedPlayback(api, false);
      writes[1]();
      await Promise.resolve();
      writes[0]();
      await Promise.resolve();
      expect(getCondensedPlayback().enabled).toBe(false);
    } finally {
      resetCondensedPlayback();
    }
  });

  it("ignores late saves after logout and malformed flags", async () => {
    let finish!: () => void;
    const api = {
      putSetting: () => new Promise<void>((done) => (finish = done)),
      getSettings: async () => ({
        settings: { condensedPlayback: { value: { enabled: "false" } } },
      }),
    } as unknown as ApiClient;
    resetCondensedPlayback();
    try {
      setCondensedPlayback(api, true);
      resetCondensedPlayback();
      finish();
      await Promise.resolve();
      expect(getCondensedPlayback().enabled).toBe(false);
      expect(await loadCondensedPlayback(api)).toBe("loaded");
      expect(getCondensedPlayback().enabled).toBe(false);
    } finally {
      resetCondensedPlayback();
    }
  });

  it("resolves previous at a cue start and both sides of grace", () => {
    const lines = [0, 2000, 4000].map((startMs, index) => ({
      startMs,
      index,
      text: "声",
      endMs: startMs + 1500,
      sourceStartMs: startMs,
    }));
    expect(prevLineStart(lines, 0)).toBeNull();
    expect(prevLineStart(lines, 4000)).toBe(2000);
    expect(prevLineStart(lines, 4800)).toBe(2000);
    expect(prevLineStart(lines, 4801)).toBe(4000);
  });

  it("counts code points for ranges but returns source offsets", () => {
    const range = "𠮷".repeat(80);
    const text = "😀" + range;
    expect(readingSelectedText(text, 1, 81, [])).toMatchObject({
      text: range,
      textOffset: 2,
      characterSelection: "range",
      exactLookup: true,
    });
    expect(readingSelectedText(text, 1, 2.5, [])).toBeNull();
    expect(readingSelectedText(text, 1.5, 3, [])).toBeNull();
  });

  it("omits timing when only one part of a token is selected", () => {
    const tokens = [
      { text: "屋根", startMs: 0, endMs: 20 },
      { text: "裏側", startMs: 20, endMs: 40 },
    ];
    expect(readingSelectedText("屋根裏側", 0, 2, tokens)).toMatchObject({
      characterSelection: "word",
      startMs: 0,
      endMs: 20,
    });
    const result = readingSelectedText("屋根裏側", 0, 3, tokens);
    expect(result?.characterSelection).toBe("range");
    expect(result?.text).toBe("屋根裏");
    expect(result?.startMs).toBeUndefined();
    expect(result?.endMs).toBeUndefined();
  });

  it("keeps selected text but omits unreliable compound timing", () => {
    const first = { text: "屋根", startMs: 0, endMs: 20 };
    for (const [startMs, endMs] of [
      [19, 40],
      [20, 20],
      [20, Infinity],
    ]) {
      const result = readingSelectedText("屋根裏", 0, 3, [
        first,
        { text: "裏", startMs, endMs },
      ]);
      expect(result?.text).toBe("屋根裏");
      expect(result?.startMs).toBeUndefined();
      expect(result?.endMs).toBeUndefined();
    }
  });

  it("converges on equal clocks and advances beyond removals", () => {
    const prefix = "rd1_" + "a".repeat(32) + "_";
    const writer = "a".repeat(16);
    const local: ReadingMarks = {
      prefix,
      writer,
      clock: 1,
      marks: [[1, 10]],
      dirty: [],
    };
    const record = {
      id: "id",
      title: "book",
      author: "",
      lang: "ja",
      sentenceCount: 513,
      durationMs: null,
      progress: emptyReadingProgress(),
      version: 1,
      updatedAtMs: 0,
    };
    const row = (v: unknown) => ({
      value: JSON.stringify(v),
      updatedAtMs: 0,
      version: 1,
    });
    const a = prefix + writer + "_";
    const b = prefix + "b".repeat(16) + "_";
    const rows = {
      [a + "p"]: row([10, 4, 10, 0]),
      [b + "p"]: row([10, 2, 20, 0]),
      [a + "0"]: row([
        [1, -10],
        [2, -90],
        [512, 999],
      ]),
      [b + "1"]: row([[513, 800]]),
    };
    const reverse = Object.fromEntries(Object.entries(rows).reverse());
    for (const changes of [rows, reverse]) {
      const { progress, state } = mergeMarks(local, record, changes);
      expect(progress.bookmarks).toEqual([]);
      expect(progress.sentence).toBe(2);
      expect(state.clock).toBe(90);
      const next = { ...progress, bookmarks: [2] };
      const edited = editMarks(state, progress, next, 50);
      expect(mergeMarks(edited, record, changes).progress.bookmarks).toEqual([
        2,
      ]);
    }
  });
});
