import { expect, it } from "vitest";
import { pronunciationAnswer, verifiedReading } from "./readerPronunciation";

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
