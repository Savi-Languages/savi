import { describe, expect, it, vi } from "vitest";
import { rangeWords } from "./readerDictionary";
import * as readingStudy from "./readingStudy";

describe("dictionary facts for a partial selection", () => {
  it("finds lexical boundaries across misaligned audio chunks", async () => {
    const original = readingStudy.segmentReadingText;
    const android = vi
      .spyOn(readingStudy, "segmentReadingText")
      .mockImplementation((text) =>
        text === "何と言う"
          ? ["何", "と", "言", "う"].map((word) => ({
              text: word,
              lemma: word,
            }))
          : original(text),
      );
    try {
      const lookup = vi.fn().mockResolvedValue({
        entries: [{ readings: ["いう"], senses: [{ glosses: ["to say"] }] }],
      });
      const result = await rangeWords(
        ["何と", "言", "うのでしょう", "？"].map((text) => ({
          text,
          lemma: text,
        })),
        { text: "うので", textOffset: 3 },
        lookup,
      );
      expect(result.map(({ word, selected }) => [word, selected])).toEqual([
        ["言う", "う"],
        ["の", "の"],
        ["でしょう", "で"],
      ]);
      expect(result[0].reading).toBe("いう");
    } finally {
      android.mockRestore();
    }
  });
  it("identifies the second occurrence and its particle", async () => {
    const major = { text: "少佐", lemma: "少佐" };
    const lookup = vi.fn().mockResolvedValue({
      entries: [{ readings: ["ショウサ"], senses: [{ glosses: ["major"] }] }],
    });
    const result = await rangeWords(
      [major, major, { text: "の", lemma: "の" }],
      { text: "佐の", textOffset: 3 },
      lookup,
    );
    expect(result).toEqual([
      { word: "少佐", selected: "佐", reading: "しょうさ", meaning: "major" },
      { word: "の", selected: "の", reading: "の", meaning: undefined },
    ]);
    expect(lookup).toHaveBeenCalledOnce();
  });
});
