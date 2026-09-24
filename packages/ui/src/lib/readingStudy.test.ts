import { it, expect } from "vitest";
import { readingReviewItem, readingTokens } from "./readingStudy";
import type { ReadingDocument } from "./reading";
it(
  "saves an untimed reading passage " + "without fabricated source timestamps",
  () => {
    const doc: ReadingDocument = {
      id: "11111111-1111-4111-8111-111111111111",
      title: "Book",
      author: "",
      lang: "ja",
      sentences: [{ text: "猫。" }, { text: "猫。" }],
    };
    const first = readingReviewItem(doc, 0),
      second = readingReviewItem(doc, 1);
    expect(first.textTiming).toBe("untimed");
    expect([second.lineStartMs, second.lineEndMs]).toEqual([0, 0]);
    expect(first.episodeId).not.toBe(second.episodeId);
  },
);
it(
  "falls back to untimed review data when an aligned passage exceeds two " +
    "minutes",
  () => {
    const doc: ReadingDocument = {
      id: "22222222-2222-4222-8222-222222222222",
      title: "Long chapter",
      author: "",
      lang: "ja",
      sentences: [{ text: "長い段落。", startMs: 1_000, endMs: 121_001 }],
    };

    expect(readingReviewItem(doc, 0)).toMatchObject({
      textTiming: "untimed",
      lineStartMs: 0,
      lineEndMs: 0,
    });
  },
);
it("omits context lines that exceed the cloud byte limit", () => {
  const doc: ReadingDocument = {
    id: "33333333-3333-4333-8333-333333333333",
    title: "Context limits",
    author: "",
    lang: "ja",
    sentences: [
      { text: "界".repeat(1_334) },
      { text: "kept" },
      { text: "target" },
    ],
  };
  const first = readingReviewItem(doc, 0),
    second = readingReviewItem(doc, 1);
  expect(first.textTiming).toBe("untimed");
  expect([second.lineStartMs, second.lineEndMs]).toEqual([0, 0]);
  expect(first.episodeId).not.toBe(second.episodeId);
});
it("falls back to untimed review data when an aligned passage exceeds two minutes", () => {
  const doc: ReadingDocument = {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Long chapter",
    author: "",
    lang: "ja",
    sentences: [{ text: "長い段落。", startMs: 1_000, endMs: 121_001 }],
  };

  expect(readingReviewItem(doc, 0)).toMatchObject({
    textTiming: "untimed",
    lineStartMs: 0,
    lineEndMs: 0,
  });
});
it("omits context lines that exceed the cloud byte limit", () => {
  const doc: ReadingDocument = {
    id: "33333333-3333-4333-8333-333333333333",
    title: "Context limits",
    author: "",
    lang: "ja",
    sentences: [
      { text: "界".repeat(1_334) },
      { text: "kept" },
      { text: "target" },
    ],
  };

  expect(readingReviewItem(doc, 2).context).toEqual(["kept"]);
});
it("uses full aligned subword coverage for a dictionary token, leaving partial coverage untimed", () => {
  const words = [
    { text: "日本", startMs: 100, endMs: 200 },
    { text: "語", startMs: 200, endMs: 300 },
  ];
  const result = readingTokens("日本語です。", words, [
    { text: "日本語", lemma: "日本語", status: "known" },
    { text: "です。" },
  ]);
  expect(result[0]).toMatchObject({
    startMs: 100,
    endMs: 300,
    status: "known",
  });
  expect(result[1].startMs).toBeUndefined();
  expect(
    readingTokens("日本語", words.slice(0, 1), [
      { text: "日本語", lemma: "日本語" },
    ])[0].startMs,
  ).toBeUndefined();
});
it(
  "uses full aligned subword coverage for a dictionary token, leaving " +
    "partial coverage untimed",
  () => {
    const words = [
      { text: "日本", startMs: 100, endMs: 200 },
      { text: "語", startMs: 200, endMs: 300 },
    ];
    const result = readingTokens("日本語です。", words, [
      { text: "日本語", lemma: "日本語", status: "known" },
      { text: "です。" },
    ]);
    expect(result[0]).toMatchObject({
      startMs: 100,
      endMs: 300,
      status: "known",
    });
    expect(result[1].startMs).toBeUndefined();
    expect(
      readingTokens("日本語", words.slice(0, 1), [
        { text: "日本語", lemma: "日本語" },
      ])[0].startMs,
    ).toBeUndefined();
  },
);
