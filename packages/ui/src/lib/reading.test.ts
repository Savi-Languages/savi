import { describe, it, expect } from "vitest";
import {
  parseReadingImport,
  portableReadingJson,
  activeReadingIndex,
  mostRecentReadingIndex,
  validateReadingDocument,
} from "./reading";

describe("reading imports", () => {
  it("preserves wrapped prose, decimals, quotes and headings", () => {
    const english = parseReadingImport(
      "book.md",
      "Intro\n# Morning\nIt costs\n3.50 today. Is that right?",
      "en",
    );
    expect(english.sentences.map((s) => s.text)).toEqual([
      "Intro",
      "# Morning",
      "It costs 3.50 today.",
      "Is that right?",
    ]);
    const japanese = parseReadingImport(
      "book.txt",
      "「晴れ\nた。」\n次は雨。",
      "ja",
    );
    expect(japanese.sentences.map((s) => s.text)).toEqual([
      "「晴れた。」",
      "次は雨。",
    ]);
  });
  it("preserves exact Japanese text, supplied word times and ruby", () => {
    const doc = parseReadingImport(
      "book.json",
      JSON.stringify({
        title: "夜",
        author: "私",
        sentences: [
          {
            text: "猫が歩く。",
            start: 1,
            end: 4,
            words: [{ word: "猫", start: 1, end: 1.5 }],
            furigana: [{ word: "猫", reading: "ねこ" }],
          },
        ],
      }),
      "ja",
    );
    expect(doc.sentences[0]).toMatchObject({
      text: "猫が歩く。",
      startMs: 1000,
      endMs: 4000,
      words: [{ text: "猫", startMs: 1000, endMs: 1500 }],
      furigana: [{ word: "猫", reading: "ねこ" }],
    });
    expect(doc.title).toBe("夜");
  });
  it("supports plain text without fabricating timestamps", () => {
    const doc = parseReadingImport(
      "日本語.txt",
      "\ufeff猫が歩く。\r\n\r\n空が青い。",
      "ja",
    );
    expect(doc.sentences.map((s) => s.text)).toEqual([
      "猫が歩く。",
      "空が青い。",
    ]);
    expect(doc.sentences[0].startMs).toBeUndefined();
  });
  it("parses SRT and VTT, retaining millisecond timing without markup", () => {
    for (const [name, text] of [
      ["a.srt", "1\n00:00:01,100 --> 00:00:02,200\n猫です。\n"],
      ["a.vtt", "WEBVTT\n\n00:01.100 --> 00:02.200 align:start\n猫です。\n"],
    ]) {
      expect(parseReadingImport(name, text, "ja").sentences[0]).toMatchObject({
        text: "猫です。",
        startMs: 1100,
        endMs: 2200,
      });
    }
  });
  it("keeps subtitle readings out of the sentence and skips VTT notes", () => {
    const source = [
      "WEBVTT",
      "",
      "NOTE editing reference",
      "00:00.100 --> 00:00.500",
      "Take two.",
      "",
      "00:01.100 --> 00:02.200",
      "<ruby>雨<rt>あめ</rt></ruby> &amp; <ruby>雪<rt>ゆき</rt></ruby>。",
    ].join("\n");
    const doc = parseReadingImport("Weather.vtt", source, "ja");
    expect(doc.sentences).toEqual([
      {
        text: "雨 & 雪。",
        startMs: 1100,
        endMs: 2200,
        furigana: [
          { word: "雨", reading: "あめ" },
          { word: "雪", reading: "ゆき" },
        ],
      },
    ]);
  });
  it("rejects malformed, oversized, reversed and mismatched timing", () => {
    for (const value of [
      null,
      {},
      { sentences: [] },
      { sentences: [{ text: "a", start: 2, end: 1 }] },
      { sentences: [{ text: "a", start: 0 }] },
      {
        sentences: [
          {
            text: "a",
            start: 0,
            end: 1,
            words: [{ word: "b", start: 0, end: 2 }],
          },
        ],
      },
    ]) {
      expect(() =>
        parseReadingImport("bad.json", JSON.stringify(value), "ja"),
      ).toThrow();
    }
    expect(() => parseReadingImport("bad.exe", "x", "ja")).toThrow();
    expect(() =>
      parseReadingImport("bad.txt", "x".repeat(2_000_001), "ja"),
    ).toThrow();
  });
  it("uses half-open intervals and leaves gaps unhighlighted", () => {
    const spans = [
      { text: "a", startMs: 100, endMs: 200 },
      { text: "b", startMs: 300, endMs: 400 },
    ];
    expect(
      [0, 100, 199, 200, 250, 300, 400].map((t) =>
        activeReadingIndex(spans, t),
      ),
    ).toEqual([-1, 0, 0, -1, -1, 1, -1]);
  });
  it("validates exported Savi reading files without inventing data", () => {
    const doc = parseReadingImport("a.txt", "散歩する。", "ja");
    expect(validateReadingDocument(doc)).toEqual(doc);
    expect(
      parseReadingImport("a.json", JSON.stringify(doc), "ja").sentences,
    ).toEqual(doc.sentences);
  });
});

it(
  "handles a mixture of timed and untimed " +
    "passages without borrowing timing",
  () => {
    const spans = [
      { text: "preface" },
      { text: "a", startMs: 100, endMs: 200 },
      { text: "aside" },
      { text: "b", startMs: 300, endMs: 400 },
    ];
    expect(activeReadingIndex(spans, 150)).toBe(1);
    expect(activeReadingIndex(spans, 350)).toBe(3);
    expect(activeReadingIndex(spans, 250)).toBe(-1);
    expect(
      [0, 100, 200, 250, 300, 400, 260, 90].map((t) =>
        mostRecentReadingIndex(spans, t),
      ),
    ).toEqual([-1, 1, 1, 1, 3, 3, 1, -1]);
  },
);
it("rejects coerced times and malformed word arrays", () => {
  for (const sentence of [
    { text: "猫", start: null, end: 1 },
    { text: "猫", start: "0", end: 1 },
    { text: "猫", words: { text: "猫" } },
  ])
    expect(() =>
      parseReadingImport(
        "bad.json",
        JSON.stringify({ sentences: [sentence] }),
        "ja",
      ),
    ).toThrow();
});

it(
  "retains named chapter boundaries and " +
    "rejects ambiguous chapter ordering",
  () => {
    const raw = {
      title: "Book",
      sentences: [{ text: "一。" }, { text: "二。" }],
      chapters: [
        { title: "First", sentence: 0 },
        { title: "Second", sentence: 1 },
      ],
    };
    expect(
      parseReadingImport("book.json", JSON.stringify(raw), "ja").chapters,
    ).toEqual(raw.chapters);
    expect(() =>
      parseReadingImport(
        "book.json",
        JSON.stringify({ ...raw, chapters: [{ title: "Bad", sentence: 2 }] }),
        "ja",
      ),
    ).toThrow(/chapter/i);
  },
);

it("preserves cue alignment without exporting device identities", () => {
  const cue = { index: 73, startMs: 123, endMs: 467 };
  const doc = {
    ...parseReadingImport("book.txt", "猫。", "ja"),
    source: { captureId: "private" } as never,
    origin: "device-capture" as const,
    sentences: [{ text: "猫。", sourceCue: cue }],
  };
  const text = portableReadingJson(doc);
  expect(text).not.toContain("private");
  expect(text).toContain("device-capture");
  const copy = parseReadingImport("copy.json", text, "ja");
  expect(copy.sentences).toEqual(doc.sentences);
  expect(copy.id).not.toBe(doc.id);
  expect(copy.origin).toBe("device-capture");
  expect(copy.source).toBeUndefined();
  for (const sourceCue of [{}, { ...cue, index: -1 }, { ...cue, endMs: 0 }]) {
    const invalid = JSON.stringify({
      sentences: [{ text: "猫。", sourceCue }],
    });
    expect(() => parseReadingImport("bad.json", invalid, "ja")).toThrow();
  }
});

it("finds the latest-starting cue that still contains the position", () => {
  const spans = [
    { startMs: 0, endMs: 10000 },
    { startMs: 2000, endMs: 4000 },
    { startMs: 12000, endMs: 13000 },
  ];
  expect(
    [1999, 2000, 3999, 4000, 9999, 10000, 12000].map((ms) =>
      activeReadingIndex(spans, ms),
    ),
  ).toEqual([0, 1, 1, 0, 0, -1, 2]);
});

describe("restored cloud limits", () => {
  it("uses the cloud UTF-8 byte limits for Japanese annotations", () => {
    const base = parseReadingImport("a.txt", "猫。", "ja");
    expect(() =>
      validateReadingDocument({ ...base, title: "猫".repeat(171) }),
    ).toThrow(/title/i);
    expect(() =>
      validateReadingDocument({
        ...base,
        sentences: [
          {
            text: "猫。",
            words: [{ text: "猫", reading: "ね".repeat(342) }],
          },
        ],
      }),
    ).toThrow(/word annotation/i);
    expect(() =>
      validateReadingDocument({
        ...base,
        sentences: [
          {
            text: "猫。",
            furigana: [{ word: "猫", reading: "ね".repeat(342) }],
          },
        ],
      }),
    ).toThrow(/furigana/i);
  });
});
