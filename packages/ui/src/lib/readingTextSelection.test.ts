import { expect, it } from "vitest";
import { readingTokens } from "./readingStudy";
import { readingSelectedText } from "./readingTextSelection";
it(
  "selects the intended repeated occurrence and retains only complete " +
    "original timing",
  () => {
    const text = "屋根裏、屋根裏。";
    const tokens = [
      { text: "屋根裏", lemma: "屋根裏", startMs: 0, endMs: 1000 },
      { text: "、" },
      { text: "屋根", lemma: "屋根", startMs: 2000, endMs: 2500 },
      { text: "裏", lemma: "裏", startMs: 2500, endMs: 3000 },
      { text: "。" },
    ];
    expect(readingSelectedText(text, 4, 7, tokens)).toMatchObject({
      text: "屋根裏",
      textOffset: 4,
      startMs: 2000,
      endMs: 3000,
      exactLookup: true,
    });
    expect(readingSelectedText(text, 1, 3, tokens)?.startMs).toBeUndefined();
  },
);
it(
  "preserves a whole token's lemma, rejects empty ranges and never splits " +
    "a surrogate pair",
  () => {
    expect(
      readingSelectedText("食べた", 0, 2, [
        { text: "食べ", lemma: "食べる" },
        { text: "た" },
      ])?.lemma,
    ).toBe("食べる");
    expect(readingSelectedText("😀雨", 0, 1, [])?.text).toBe("😀");
    expect(readingSelectedText("😀雨", 1, 2, [])?.textOffset).toBe(2);
    for (const range of [
      [0, 0],
      [-1, 1],
      [0, 10],
      [2, 1],
    ])
      expect(readingSelectedText("雨", range[0], range[1], [])).toBeNull();
    expect(readingSelectedText("　 ", 0, 2, [])).toBeNull();
    expect(readingSelectedText("雨".repeat(81), 0, 81, [])).toBeNull();
  },
);

it.each([false, true])(
  "uses the imported range across differently analyzed tokens (%s)",
  (analyzed) => {
    const text = "食べました、食べました。";
    const words = [
      { text: "食べました", startMs: 100, endMs: 900 },
      { text: "食べました", startMs: 1400, endMs: 2100 },
    ];
    const evidence = analyzed
      ? [
          { text: "食べ", lemma: "食べる" },
          { text: "ました", lemma: "ます" },
          { text: "、" },
          { text: "食べ", lemma: "食べる" },
          { text: "ました", lemma: "ます" },
          { text: "。" },
        ]
      : undefined;
    const tokens = readingTokens(text, words, evidence);
    expect(readingSelectedText(text, 6, 11, tokens, words)).toMatchObject({
      textOffset: 6,
      startMs: 1400,
      endMs: 2100,
    });
    expect(
      readingSelectedText(text, 6, 8, tokens, words)?.startMs,
    ).toBeUndefined();
  },
);
