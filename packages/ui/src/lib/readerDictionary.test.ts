import { describe, expect, it, vi } from "vitest";
import { rangeWords, readerDictionary } from "./readerDictionary";
import { api } from "./instances";
import * as card from "./reviewCard";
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
  it(
    "recognizes whole Japanese words " + "inside an Android compound token",
    async () => {
      const compound = "敏腕弁護士先生";
      const android = vi
        .spyOn(readingStudy, "segmentReadingText")
        .mockReturnValue([{ text: compound, lemma: compound }]);
      const entries = [
        ["敏腕", "びんわん", "skill"],
        ["弁護士", "べんごし", "lawyer"],
        ["先生", "せんせい", "teacher"],
      ];
      const prefix = vi.fn(async (text: string) => {
        const part = entries.find(([term]) => text.startsWith(term));
        return part
          ? {
              lang: "ja",
              term: part[0],
              entries: [
                {
                  kanji: [],
                  readings: [part[1]],
                  senses: [{ pos: [], glosses: [part[2]] }],
                },
              ],
            }
          : null;
      });
      const lookup = vi.fn();
      const tokens = [{ text: compound, lemma: compound }];
      try {
        const whole = await rangeWords(
          tokens,
          { text: compound, textOffset: 0 },
          lookup,
          "ja",
          prefix,
        );
        expect(whole.map((p) => [p.word, p.reading, p.meaning])).toEqual(
          entries,
        );
        const lawyer = await rangeWords(
          tokens,
          { text: "弁護士", textOffset: 2 },
          lookup,
          "ja",
          prefix,
        );
        expect(lawyer.map((p) => [p.selected, p.word])).toEqual([
          ["弁護士", "弁護士"],
        ]);
        expect(lookup).not.toHaveBeenCalled();
        const partial = await rangeWords(
          tokens,
          { text: "護士先", textOffset: 3 },
          lookup,
          "ja",
          prefix,
        );
        expect(partial.map((p) => [p.selected, p.word])).toEqual([
          ["護士", "弁護士"],
          ["先", "先生"],
        ]);
      } finally {
        android.mockRestore();
      }
    },
  );

  it(
    "keeps an unverified Android kanji " + "run from asserting a fragment",
    async () => {
      const compound = { text: "敏腕弁護士先生", lemma: "敏腕弁護士先生" };
      const android = vi
        .spyOn(readingStudy, "segmentReadingText")
        .mockReturnValue([compound]);
      try {
        const words = await rangeWords(
          [compound],
          { text: "弁護士", textOffset: 2 },
          vi.fn().mockResolvedValue(undefined),
          "ja",
          vi.fn().mockResolvedValue(null),
        );
        expect(words).toEqual([
          expect.objectContaining({
            word: "弁護士",
            selected: "弁護士",
            uncertainBoundary: true,
          }),
        ]);
      } finally {
        android.mockRestore();
      }
    },
  );
  it(
    "checks the selected kana boundaries " +
      "before calling a range a fragment",
    async () => {
      const fallback = vi
        .spyOn(readingStudy, "segmentReadingText")
        .mockImplementation((text) => [{ text, lemma: text }]);
      const forms = ["ないで", "ですが", "すが", "ない", "ありがとう"];
      const longest = vi.fn(async (text: string) => {
        const term = forms.find((form) => text.startsWith(form));
        return term
          ? {
              lang: "ja",
              term,
              entries: [
                {
                  readings: [term],
                  kanji: [],
                  senses: [{ glosses: ["negative"], pos: [] }],
                },
              ],
            }
          : null;
      });
      const analyze = (text: string, selected: string, offset: number) =>
        rangeWords(
          [{ text, lemma: text }],
          { text: selected, textOffset: offset },
          vi.fn(),
          "ja",
          longest,
        );
      try {
        const [negative] = await analyze("ないですが", "ない", 0);
        expect(negative.word).toBe("ない");
        expect(negative.selectedOffset).toBeUndefined();
        expect(negative.uncertainBoundary).toBeUndefined();
        const [inside] = await analyze("ありがとう", "りが", 1);
        expect(inside).toMatchObject({
          word: "ありがとう",
          selected: "りが",
          selectedOffset: 1,
        });
        const [unknown] = await analyze("もったいなさすぎる", "ったい", 1);
        expect(unknown.uncertainBoundary).toBe(true);
        expect(unknown.selectedOffset).toBeUndefined();
        expect(await analyze("ないですが", "ない", 2)).toEqual([]);
      } finally {
        fallback.mockRestore();
      }
    },
  );

  it("identifies incomplete words in other study languages", async () => {
    const lookup = vi.fn();
    const result = await rangeWords(
      [{ text: "Buona sera" }],
      { text: "na se", textOffset: 3 },
      lookup,
      "it",
    );
    expect(result.map((p) => [p.selected, p.word])).toEqual([
      ["na", "Buona"],
      ["se", "sera"],
    ]);
    expect(lookup).not.toHaveBeenCalled();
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
      {
        word: "少佐",
        selected: "佐",
        selectedOffset: 1,
        reading: "しょうさ",
        meaning: "major",
      },
      { word: "の", selected: "の", reading: "の", meaning: undefined },
    ]);
    expect(lookup).toHaveBeenCalledOnce();
  });
});

it("does not drop middle words from long pronunciation ranges", async () => {
  const tokens = [
    ["二人", "ふたり"],
    ["が", "が"],
    ["午後", "ごご"],
    ["に", "に"],
    ["出勤", "しゅっきん"],
  ].map(([text, reading]) => ({ text, lemma: text, reading }));
  const parts = await rangeWords(
    tokens,
    {
      text: tokens.map((t) => t.text).join(""),
      textOffset: 0,
    },
    async () => undefined,
  );
  expect(parts.map((w) => w.selected).join("")).toBe("二人が午後に出勤");
  expect(parts.map((w) => w.reading).join("")).toBe("ふたりがごごにしゅっきん");
});

it("falls back to the dictionary on older servers", async () => {
  const dictionary = { lang: "ja", term: "雨", entries: [] };
  const client = vi.spyOn(readingStudy, "readingStudyApi").mockReturnValue(api);
  const prompt = vi
    .spyOn(card, "reviewCardPrompt")
    .mockRejectedValue(new card.MissingCloudCardRoute("Older server"));
  const lookup = vi.spyOn(api, "getDict").mockResolvedValue(dictionary);
  const item = { lang: "ja", focus: "雨" } as Parameters<
    typeof readerDictionary
  >[0];
  const token = api.token;
  try {
    await expect(readerDictionary(item, "雨")).resolves.toEqual(dictionary);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("ja", "雨");
    lookup.mockClear();
    prompt.mockRejectedValueOnce(Error("Card service temporarily unavailable"));
    await expect(readerDictionary(item, "雨")).rejects.toThrow(
      "temporarily unavailable",
    );
    expect(lookup).not.toHaveBeenCalled();
    prompt.mockImplementationOnce(async () => {
      api.setToken("dev:different-dictionary-account");
      throw new card.MissingCloudCardRoute("Older server");
    });
    await expect(readerDictionary(item, "雨")).rejects.toThrow("Older server");
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    api.setToken(token ?? "");
    lookup.mockRestore();
    prompt.mockRestore();
    client.mockRestore();
  }
});

it("checks every entry before assigning a reading to a range", async () => {
  const token = { text: "明日", lemma: "明日", textOffset: 0 };
  const lookup = vi.fn().mockResolvedValue({
    lang: "ja",
    term: token.text,
    entries: [
      { readings: ["あす"], senses: [] },
      { readings: ["あした"], senses: [] },
    ],
  });
  expect((await rangeWords([token], token, lookup))[0].reading).toBeUndefined();
  const spoken = { ...token, reading: "アシタ" };
  expect((await rangeWords([spoken], token, lookup))[0].reading).toBe("あした");
});

it("normalizes equivalent spellings before counting readings", async () => {
  const token = { text: "切符", lemma: "切符", textOffset: 0 };
  const lookup = vi.fn().mockResolvedValue({
    lang: "ja",
    term: token.text,
    entries: [{ readings: ["きっぷ", "キップ", "ｷｯﾌﾟ"], senses: [] }],
  });
  expect((await rangeWords([token], token, lookup))[0].reading).toBe("きっぷ");
});

it("keeps ambiguous readings open until a token disambiguates", async () => {
  const lookup = vi.fn().mockResolvedValue({
    entries: [{ readings: ["あす", "あした"], senses: [] }],
  });
  const token = { text: "明日", lemma: "明日", textOffset: 0 };
  expect((await rangeWords([token], token, lookup))[0].reading).toBeUndefined();
  expect(
    (await rangeWords([{ ...token, reading: "アシタ" }], token, lookup))[0]
      .reading,
  ).toBe("あした");
});
