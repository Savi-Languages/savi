import { describe, expect, it } from "vitest";
import {
  groupTranscriptLines,
  transcriptGroupText,
} from "./transcriptGrouping";
import type { SidecarLine } from "./types";

const line = (
  index: number,
  text: string,
  startMs: number,
  endMs = startMs + 700,
): SidecarLine => ({
  index,
  text,
  startMs,
  endMs,
  sourceStartMs: startMs,
});

describe("groupTranscriptLines", () => {
  it("keeps distinct speakers and completed Japanese captions apart", () => {
    const captions = [
      "少佐の瞳があります",
      "少佐の瞳と同じ色です",
      "（少佐）どうした？",
      "「本当？」",
      "そうです",
    ];
    const groups = groupTranscriptLines(
      captions.map((text, i) => line(i, text, i * 800)),
    );
    expect(groups.map((group) => transcriptGroupText(group.lines))).toEqual(
      captions,
    );
    expect(
      groupTranscriptLines([
        line(1, "分かります", 0),
        line(2, "が、難しいです", 800),
      ]),
    ).toHaveLength(1);
  });

  it(
    "renders adjacent unfinished captions as one thought while retaining " +
      "every source line",
    () => {
      const lines = [
        line(10, "何千何万というナイフで", 0),
        line(11, "あなたの心を刺していくんです。", 900),
      ];
      const groups = groupTranscriptLines(lines);
      expect(groups).toHaveLength(1);
      expect(groups[0].positions).toEqual([0, 1]);
      expect(groups[0].lines).toEqual(lines);
      expect(transcriptGroupText(groups[0].lines)).toBe(
        "何千何万というナイフであなたの心を刺していくんです。",
      );
    },
  );

  it(
    "does not cross a completed thought, a large timing gap, or its small " +
      "safety bounds",
    () => {
      expect(
        groupTranscriptLines([line(1, "Done.", 0), line(2, "Next", 500)]),
      ).toHaveLength(2);
      expect(
        groupTranscriptLines([
          line(1, "Still going", 0),
          line(2, "Later", 4_000),
        ]),
      ).toHaveLength(2);
      expect(
        groupTranscriptLines([
          line(1, "a", 0),
          line(2, "b", 400),
          line(3, "c", 800),
          line(4, "d", 1_200),
        ]),
      ).toHaveLength(2);
    },
  );
});
