import { expect, it } from "vitest";
import { readingTokens } from "./readingStudy";
// Regression: ISSUE-002 — unannotated episode evidence disabled all word
// lookup. Found by /qa on 2026-09-14. Report:
// .gstack/qa-reports/reading-visual-2026-09-14.md
it(
  "retains lookup for text-only evidence without inventing knowledge or " +
    "timing",
  () => {
    const text = "花とＡＩは相性いいんじゃね？";
    const tokens = readingTokens(text, undefined, [{ text }]);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    expect(tokens.some((t) => t.lemma === "相性")).toBe(true);
    expect(
      tokens.every(
        (t) => !t.status && !t.reportable && t.startMs === undefined,
      ),
    ).toBe(true);
  },
);
it("retains supplied alignment when evidence has no lexical analysis", () => {
  const tokens = readingTokens(
    "猫がいます。",
    [{ text: "猫", startMs: 100, endMs: 200, reading: "ねこ" }],
    [{ text: "猫がいます。" }],
  );
  expect(tokens[0]).toMatchObject({
    text: "猫",
    lemma: "猫",
    startMs: 100,
    endMs: 200,
  });
});
it(
  "keeps uncovered words selectable when an import only times part of a " +
    "sentence",
  () => {
    const tokens = readingTokens(
      "猫と相性がいい。",
      [{ text: "猫", startMs: 100, endMs: 200, reading: "ねこ" }],
      undefined,
    );
    expect(tokens.map((t) => t.text).join("")).toBe("猫と相性がいい。");
    expect(tokens.find((t) => t.text === "相性")).toMatchObject({
      lemma: "相性",
    });
    expect(tokens.find((t) => t.text === "相性")?.startMs).toBeUndefined();
    expect(tokens[0]).toMatchObject({
      text: "猫",
      startMs: 100,
      endMs: 200,
      reading: "ねこ",
    });
  },
);
it(
  "keeps lookup inside unanalyzed evidence spans without assigning " +
    "knowledge",
  () => {
    const tokens = readingTokens("猫と相性がいい。", undefined, [
      { text: "猫", lemma: "猫", status: "known", reportable: true },
      { text: "と相性がいい。" },
    ]);
    expect(tokens.find((t) => t.text === "相性")).toMatchObject({
      lemma: "相性",
    });
    expect(tokens.find((t) => t.text === "相性")?.status).toBeUndefined();
    expect(tokens[0].status).toBe("known");
    expect(tokens.map((t) => t.text).join("")).toBe("猫と相性がいい。");
  },
);
