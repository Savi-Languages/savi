import { describe, expect, it, vi } from "vitest";
import { rangeWords } from "./readerDictionary";

describe("dictionary facts for a partial selection", () => {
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
