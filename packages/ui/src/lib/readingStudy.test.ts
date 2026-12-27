import { it, expect } from "vitest";
import {
  readingEvidenceForDocument,
  readingReviewItem,
  readingTokens,
} from "./readingStudy";
import type { ReadingDocument } from "./reading";
import { ApiError } from "./api";
it(
  "keeps dictionary-merged grammar neutral " +
    "even when it has a lookup lemma",
  async () => {
    const result = await readingEvidenceForDocument(
      {
        id: "local",
        title: "Episode",
        author: "",
        lang: "ja",
        sentences: [{ text: "来ました" }],
        source: { episodeId: "ep" } as ReadingDocument["source"],
      },
      0,
      24,
      {
        load: async () => {
          throw new ApiError(404, "Missing");
        },
        enhanceLocalEpisode: true,
        analyze: async () => ({
          lang: "ja",
          lines: [
            {
              index: 0,
              tokens: [
                { text: "来", lemma: "来る", bucket: "known" },
                {
                  text: "ました",
                  lemma: "ました",
                  parts: [
                    { text: "まし", lemma: null },
                    { text: "た", lemma: null },
                  ],
                },
              ],
            },
          ],
        }),
      },
    );
    expect(result.sentences[0].tokens[0].status).toBe("known");
    expect(result.sentences[0].tokens[1]).toMatchObject({
      lemma: "ました",
      reportable: false,
    });
    expect(result.sentences[0].tokens[1].status).toBeUndefined();
  },
);
it(
  "ignores legacy vocabulary statuses " + "on explicitly nonreportable tokens",
  () => {
    const tokens = readingTokens("来ました", undefined, [
      { text: "来", lemma: "来る", reportable: true, status: "known" },
      { text: "まし", lemma: "ます", reportable: false, status: "no_evidence" },
      { text: "た", lemma: "た", reportable: false, status: "studied" },
    ]);
    expect(tokens.map((t) => t.status)).toEqual([
      "known",
      undefined,
      undefined,
    ]);
  },
);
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

  expect(readingReviewItem(doc, 2).context).toEqual(["kept"]);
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

it(
  "keeps local captured transcripts selectable when cloud evidence has no " +
    "synced reading",
  async () => {
    const doc: ReadingDocument = {
      id: "44444444-4444-4444-8444-444444444444",
      title: "Captured episode",
      author: "Show",
      lang: "ja",
      sentences: [{ text: "猫と相性がいい。" }],
      source: {
        kind: "episode",
        episodeKey: "show/episode",
        episodeId: "episode",
        captureId: "capture",
        showKey: "show",
        showTitle: "Show",
        transcriptHash: "a".repeat(64),
        sidecarHash: "b".repeat(64),
        audioMd5: null,
        adapterVersion: 1,
        transcriptScope: "raw-track",
        audioCoverage: "partial",
      },
    };
    const result = await readingEvidenceForDocument(doc, 0, 24, async () => {
      throw new ApiError(404, "Reading not found");
    });
    expect(result.sentences[0].tokens.map((token) => token.text).join("")).toBe(
      doc.sentences[0].text,
    );
    expect(
      result.sentences[0].tokens.some((token) => token.lemma === "相性"),
    ).toBe(true);
    expect(result.sentences[0].tokens.every((token) => !token.status)).toBe(
      true,
    );
  },
);

it(
  "restores furigana and learning buckets for an explicitly enhanced local " +
    "episode",
  async () => {
    const doc: ReadingDocument = {
      id: "66666666-6666-4666-8666-666666666666",
      title: "Captured episode",
      author: "Show",
      lang: "ja",
      sentences: [{ text: "猫が歩く。" }],
      source: {
        kind: "episode",
        episodeKey: "show/episode",
        episodeId: "episode",
        captureId: "capture",
        showKey: "show",
        showTitle: "Show",
        transcriptHash: "a".repeat(64),
        sidecarHash: "b".repeat(64),
        audioMd5: null,
        adapterVersion: 1,
        transcriptScope: "raw-track",
        audioCoverage: "partial",
      },
    };
    const analyze = async () => ({
      lang: "ja",
      lines: [
        {
          index: 0,
          tokens: [
            {
              text: "猫",
              lemma: "猫",
              reading: "ねこ",
              bucket: "known" as const,
            },
            { text: "が" },
            {
              text: "歩く",
              lemma: "歩く",
              reading: "あるく",
              bucket: "word_box" as const,
            },
            { text: "。" },
          ],
        },
      ],
    });

    const result = await readingEvidenceForDocument(doc, 0, 24, {
      load: async () => {
        throw new ApiError(404, "Reading not found");
      },
      analyze,
      enhanceLocalEpisode: true,
    });

    expect(result.sentences[0].tokens).toEqual([
      expect.objectContaining({ text: "猫", reading: "ねこ", status: "known" }),
      expect.objectContaining({ text: "が" }),
      expect.objectContaining({
        text: "歩く",
        reading: "あるく",
        status: "studied",
      }),
      expect.objectContaining({ text: "。" }),
    ]);
    expect(result.sentences[0].tokens.map((token) => token.text).join("")).toBe(
      doc.sentences[0].text,
    );
  },
);

it("does not hide evidence failures for cloud-synced books", async () => {
  await expect(
    readingEvidenceForDocument(
      {
        id: "55555555-5555-4555-8555-555555555555",
        title: "Cloud book",
        author: "",
        lang: "ja",
        sentences: [{ text: "猫。" }],
      },
      0,
      24,
      async () => {
        throw new ApiError(503, "maintenance");
      },
    ),
  ).rejects.toMatchObject({ status: 503 });
});

it("reuses the document locale for all untimed spans and cues", () => {
  const NativeSegmenter = Intl.Segmenter;
  const locales: unknown[] = [];
  class TrackingSegmenter extends NativeSegmenter {
    constructor(...args: ConstructorParameters<typeof NativeSegmenter>) {
      super(...args);
      locales.push(args[0]);
    }
  }
  Object.defineProperty(Intl, "Segmenter", { value: TrackingSegmenter });
  try {
    const words = [{ text: "mot" }];
    const first = readingTokens("un mot ici.", words, undefined, "fr-CA");
    expect(first.map((word) => word.text).join("")).toBe("un mot ici.");
    expect(
      readingTokens("autre mot.", undefined, undefined, "fr-CA")[0],
    ).toMatchObject({ text: "autre", lemma: "autre" });
    expect(locales).toEqual(["fr-CA"]);
    const regional = readingTokens("猫。", undefined, undefined, "ja-JP");
    expect(regional[0]).toEqual({ text: "猫", lemma: "猫" });
    expect(locales).toEqual(["fr-CA", "ja-JP"]);
  } finally {
    Object.defineProperty(Intl, "Segmenter", { value: NativeSegmenter });
  }
});

it("preserves text and punctuation for legacy language names", () => {
  const tokens = readingTokens("l’été!", undefined, undefined, "old French");
  expect(tokens).toEqual([{ text: "l’été", lemma: "l’été" }, { text: "!" }]);
});
