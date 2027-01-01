import { expect, it } from "vitest";
import { indexPassage, searchPassages } from "./transcriptSearch";

const spanish = (index: number, text: string) =>
  indexPassage(
    { text, startMs: index * 2000, endMs: index * 2000 + 1700 },
    index,
    "es",
  );

it("finds inflections, phrases and gaps in a large collection", () => {
  const lines = Array.from({ length: 12500 }, (_, i) =>
    spanish(i, "Una frase más."),
  );
  lines.push(spanish(12500, "Ayer hablamos de las noticias."));
  const begin = performance.now();
  const results = searchPassages(lines, "hablar");
  const elapsed = performance.now() - begin;
  console.info("Offline search, 12,501 passages (ms)", elapsed.toFixed(2));
  expect(results).toMatchObject([{ index: 12500, match: "Base form" }]);
  expect(searchPassages(lines, "hablamos de")).toMatchObject([
    { index: 12500, match: "Text" },
  ]);
  expect(searchPassages(lines, "ayer … noticias")).toMatchObject([
    { index: 12500, match: "Pattern" },
  ]);
  expect(searchPassages(lines, "noticias … ayer")).toEqual([]);
});

it("keeps distinct source and playback clocks for identical lines", () => {
  const rows = [2, 8].map((index) =>
    indexPassage(
      {
        text: "食べました。",
        startMs: index * 100,
        endMs: index * 100 + 50,
        sourceCue: {
          index: index + 9,
          startMs: index * 300,
          endMs: index * 300 + 50,
        },
        furigana: [{ word: "食", reading: "た" }],
      },
      index,
      "ja",
    ),
  );
  expect(searchPassages(rows, "食べる")).toMatchObject([
    {
      index: 2,
      match: "Base form",
      startMs: 200,
      endMs: 250,
      sourceCue: { index: 11, startMs: 600 },
    },
    {
      index: 8,
      match: "Base form",
      startMs: 800,
      endMs: 850,
      sourceCue: { index: 17, startMs: 2400 },
    },
  ]);
  expect(searchPassages(rows, "ﾀﾍﾞﾏｼﾀ")).toHaveLength(2);
});

it("uses lemmas, readings, saved translations and current knowledge", () => {
  const row = indexPassage(
    { text: "雨が降った" },
    3,
    "ja",
    [
      { text: "雨", lemma: "雨", reading: "あめ" },
      { text: "が", reportable: false },
      { text: "降っ", reading: "ふっ", lemma: "降る" },
      { text: "た", reportable: false },
    ],
    "It rained",
  );
  expect(searchPassages([row], "降る")).toMatchObject([{ match: "Base form" }]);
  expect(searchPassages([row], "アメガフッタ")).toMatchObject([
    { match: "Reading" },
  ]);
  expect(searchPassages([row], "rained")).toMatchObject([
    { match: "Translation" },
  ]);
  expect(searchPassages([row], "雨", new Set())).toHaveLength(0);
  expect(searchPassages([row], "雨", new Set(["雨"]))).toHaveLength(1);
  expect(searchPassages([row], "雨", new Set(["雨", "降る"]))).toHaveLength(0);
  expect(searchPassages([row], "雪", new Set(["雨"]))).toHaveLength(0);
  const repeated = indexPassage({ text: "Pan, pan." }, 2, "es", [
    { text: "Pan", lemma: "pan" },
    { text: ", " },
    { text: "pan", lemma: "pan" },
    { text: "." },
  ]);
  expect(searchPassages([repeated], "pan", new Set())).toHaveLength(1);
  const unassessed = indexPassage({ text: "雨が降った" }, 1, "ja");
  expect(searchPassages([unassessed], "雨", new Set())).toHaveLength(0);
});

it("keeps rain out of train in saved translations", () => {
  const translations = [
    "The train arrived.",
    "It rained heavily.",
    "A train in the rain.",
    "The forecast calls for “Rain!”",
    "A grain of salt.",
    "It came by train, rain or shine.",
  ];
  const rows = translations.map((translation, i) =>
    indexPassage({ text: "例文" }, i, "ja", undefined, translation),
  );
  expect(searchPassages(rows, "rain").map((hit) => hit.index)).toEqual([
    1, 2, 3, 5,
  ]);
  expect(searchPassages(rows, "train").map((hit) => hit.index)).toEqual([
    0, 2, 5,
  ]);
});

it("retains direct snippets and unspaced translations", () => {
  const row = indexPassage({ text: "A train" }, 0, "en", undefined, "今は大雨");
  expect(searchPassages([row], "rain")[0].match).toBe("Text");
  expect(searchPassages([row], "大雨")[0].match).toBe("Translation");
});

it("keeps imported readings when analyzer coverage is partial", () => {
  const row = indexPassage(
    {
      text: "銀色の鏡",
      words: [{ text: "鏡", reading: "かがみ" }],
    },
    0,
    "ja",
    [{ text: "銀色", reading: "ぎんいろ" }, { text: "の鏡" }],
  );
  expect(searchPassages([row], "カガミ")[0]?.match).toBe("Reading");
  expect(searchPassages([row], "ぎんいろ")[0]?.match).toBe("Reading");
});

it("respects language and explicit analysis for inflections", () => {
  const row = (text: string, lang: string) => indexPassage({ text }, 1, lang);
  for (const [lang, text, term] of [
    ["es-ES", "Ayer cantasteis juntos.", "cantar"],
    ["es", "Antes comíais juntos.", "comer"],
    ["ja-JP", "お昼に食べた。", "食べる"],
    ["ja", "駅へ行った。", "行く"],
    ["ja", "話してくれた。", "話す"],
    ["ja", "本を読んだ。", "読む"],
  ]) {
    const match = row(text, lang);
    expect(searchPassages([match], term)).toMatchObject([
      { match: "Base form" },
    ]);
    expect(searchPassages([row(text, "en")], term)).toEqual([]);
    expect(searchPassages([match], term, new Set())).toEqual([]);
  }
  const analyzed = indexPassage({ text: "行った" }, 1, "ja", [
    { text: "行った", lemma: "行う" },
  ]);
  expect(searchPassages([analyzed], "行く")).toEqual([]);
});
