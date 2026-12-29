import { expect, it } from "vitest";
import {
  readingNote,
  pronunciationAnswer,
  verifiedReading,
} from "./readerPronunciation";

it("uses the exact reading for a named word after another question", () => {
  const reading = verifiedReading(
    { text: "何と" },
    {
      lang: "ja",
      term: "何と",
      entries: [{ kanji: ["何と"], readings: ["なんと"], senses: [] }],
    },
  );
  expect(
    pronunciationAnswer(
      "How is 何と pronounced in this line?",
      "何と",
      reading!,
      true,
    ),
  ).toBe("何と is read なんと.");
});

it("keeps ambiguous readings and inflected dictionary forms contextual", () => {
  const dictionary = {
    lang: "ja",
    term: "開く",
    entries: [{ kanji: ["開く"], readings: ["あく", "ひらく"], senses: [] }],
  };
  expect(verifiedReading({ text: "開く" }, dictionary)).toBeUndefined();
  expect(verifiedReading({ text: "開いた" }, dictionary)).toBeUndefined();
  expect(
    verifiedReading({ text: "開いた", reading: "ヒライタ" }, dictionary),
  ).toBe("ひらいた");
  expect(
    pronunciationAnswer("How is 言う pronounced?", "何と", "なんと", false),
  ).toBeUndefined();
  expect(
    pronunciationAnswer("How is it pronounced?", "何と", "なんと", true),
  ).toBeUndefined();
});

it("rejects a reading from a dictionary in another language", () => {
  const token = { text: "明日" };
  const dictionary = {
    term: token.text,
    lang: "zh",
    entries: [{ kanji: [token.text], readings: ["míngrì"], senses: [] }],
  };
  expect(verifiedReading(token, dictionary)).toBeUndefined();
});

it("ignores entries for a different spelling of the lookup", () => {
  const dictionary = {
    term: "明日",
    lang: "ja-JP",
    entries: [{ kanji: ["昨日"], readings: ["きのう"], senses: [] }],
  };
  expect(verifiedReading({ text: "明日" }, dictionary)).toBeUndefined();
  dictionary.entries.push({
    kanji: ["明日"],
    readings: [" アシタ "],
    senses: [],
  });
  expect(verifiedReading({ text: "明日" }, dictionary)).toBe("あした");
});

it("only explains attested compound readings", () => {
  expect(readingNote("夕暮れ", "ユウグレ")).toContain("ぐれ");
  expect(readingNote("夕暮れ", "ゆうぐれ")).toContain("くれ");
  expect(readingNote("切符", "きっぷ")).toContain("silent beat");
  expect(readingNote("明日", "あした")).toContain("whole word");
  expect(readingNote("明日", "あす")).toBeUndefined();
  expect(readingNote("明日")).toBeUndefined();
  expect(readingNote("暮れ", "くれ")).toBeUndefined();
  expect(
    pronunciationAnswer("How do I read it?", "切符", "きっぷ", false),
  ).toContain("っ");
});
