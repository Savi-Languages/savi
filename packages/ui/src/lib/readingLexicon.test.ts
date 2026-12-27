import { expect, it } from "vitest";
import { ReadingLexicon } from "./readingLexicon";

const entry = (word: string) => ({
  kanji: [word],
  readings: [word],
  senses: [{ pos: ["noun"], glosses: [word] }],
});
const pack = {
  version: 1,
  lang: "ja",
  forms: { 屋根: [0], 屋根裏: [1], 雨: [2] },
  entries: [entry("屋根"), entry("屋根裏"), entry("雨")],
};
it(
  "matches the longest dictionary expression without swallowing the " +
    "following text",
  () => {
    const lexicon = new ReadingLexicon(pack);
    expect(lexicon.longest("屋根裏の散歩者")?.term).toBe("屋根裏");
    expect(lexicon.longest("雨が降る")?.term).toBe("雨");
    expect(lexicon.lookup("constructor").entries).toEqual([]);
    expect(lexicon.longest("知らない表現")).toBeNull();
  },
);
it("rejects malformed dictionaries and preserves ranked meanings", () => {
  expect(() => new ReadingLexicon({ version: 9 })).toThrow();
  const lexicon = new ReadingLexicon({ ...pack, forms: { 雨: [2, 0] } });
  expect(lexicon.lookup("雨").entries.map((e) => e.kanji[0])).toEqual([
    "雨",
    "屋根",
  ]);
});
