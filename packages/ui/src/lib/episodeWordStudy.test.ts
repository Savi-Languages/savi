import { describe, expect, it } from "vitest";
import { episodeWordStudy, episodeWordReviewItem } from "./episodeWordStudy";
import type { LibraryEpisode } from "./driveLibrary";
import type { SidecarLine } from "./types";

const episode: LibraryEpisode = {
  id: "show/ep2",
  title: "Episode 2",
  show: "Show",
  lang: "ja",
  source: "daemon",
  lineCount: 2,
  durationMs: 9000,
  takeCount: 1,
};
const lines: SidecarLine[] = [
  { index: 10, text: "雨、", startMs: 1000, endMs: 2000, sourceStartMs: 11000 },
  {
    index: 20,
    text: "雨です。",
    startMs: 2100,
    endMs: 4000,
    sourceStartMs: 12100,
  },
];
const group = { positions: [0, 1], lines, startMs: 1000, endMs: 4000 };
const annotations = new Map([
  [10, [{ text: "雨", lemma: "雨" }, { text: "、" }]],
  [20, [{ text: "雨", lemma: "雨" }, { text: "です。" }]],
]);

describe("Re-listen word study context", () => {
  it(
    "rejects stale analysis instead of " +
      "silently selecting a different word",
    () => {
      const stale = new Map(annotations);
      stale.set(20, [{ text: "別", lemma: "別" }]);
      expect(() =>
        episodeWordStudy(episode, "ja", lines, group, stale, 20, 0),
      ).toThrow("subtitle changed");
    },
  );
  it(
    "keeps the exact tapped occurrence in a grouped subtitle, with real " +
      "sentence timing",
    () => {
      const result = episodeWordStudy(
        episode,
        "ja",
        lines,
        group,
        annotations,
        20,
        0,
      );
      expect(result.doc.sentences[result.index]).toMatchObject({
        text: "雨、雨です。",
        startMs: 1000,
        endMs: 4000,
      });
      expect(result.studyGroup.cues).toEqual([
        { line: lines[0], offset: 0 },
        { line: lines[1], offset: 2 },
      ]);
      expect(result.token).toMatchObject({ text: "雨", textOffset: 2 });
      expect(result.token.startMs).toBeUndefined();
      expect(result.tokens.map((t) => t.text).join("")).toBe("雨、雨です。");
    },
  );
  it("preserves the real episode identity when saving or marking known", () => {
    const result = episodeWordStudy(
      episode,
      "ja",
      lines,
      group,
      annotations,
      20,
      0,
    );
    const item = episodeWordReviewItem(
      episode,
      result.doc,
      result.index,
      result.token,
    );
    expect(item).toMatchObject({
      episodeId: "show/ep2",
      show: "Show",
      focus: "雨",
      lineStartMs: 1000,
      lineEndMs: 4000,
      lineText: "雨、雨です。",
      reason: "Saved while listening",
    });
  });
  it(
    "includes preceding context without duplicating earlier cues from the " +
      "same group",
    () => {
      const before = {
        ...lines[0],
        index: 0,
        text: "前の文。",
        startMs: 0,
        endMs: 900,
      };
      const result = episodeWordStudy(
        episode,
        "ja",
        [before, ...lines],
        group,
        annotations,
        20,
        0,
      );
      expect(
        episodeWordReviewItem(episode, result.doc, result.index, result.token)
          .context,
      ).toEqual(["前の文。"]);
    },
  );
  it("retains spaces when grouping Latin subtitles", () => {
    const english = lines.map((line, i) => ({
      ...line,
      text: i ? "world" : "hello",
    }));
    const result = episodeWordStudy(
      episode,
      "en",
      english,
      { ...group, lines: english },
      new Map([
        [10, [{ text: "hello", lemma: "hello" }]],
        [20, [{ text: "world", lemma: "world" }]],
      ]),
      20,
      0,
    );
    expect(result.token.textOffset).toBe(6);
    expect(result.tokens.map((t) => t.text).join("")).toBe("hello world");
  });
});
