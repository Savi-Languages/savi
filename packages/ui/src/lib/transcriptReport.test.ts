import { expect, it, vi } from "vitest";
import { transcriptReport } from "./transcriptReport";
import type { Sidecar, WordsReport } from "./types";

it("excludes a kanji split off an inflected verb on Android", () => {
  const line = "書けない。傘を。";
  class DeviceSegmenter {
    segment() {
      let index = 0;
      return ["書", "けない", "。", "傘", "を", "。"].map((segment) => {
        const entry = { segment, index, isWordLike: segment !== "。" };
        index += segment.length;
        return entry;
      });
    }
  }
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, {
      Segmenter: { value: DeviceSegmenter },
    }),
  );
  try {
    const result = transcriptReport(
      {
        lang: "ja",
        lines: [{ text: line, startMs: 0, endMs: 500 }],
      } as Sidecar,
      {
        wordBox: [{ lemma: "書" }, { lemma: "傘" }],
      } as WordsReport,
    );
    expect(result.words).toEqual([{ term: "傘", example: line, count: 1 }]);
  } finally {
    vi.unstubAllGlobals();
  }
});
