import { describe, expect, it, vi } from "vitest";
import { api } from "./instances";
import { explainSelection } from "./readerAssistant";

describe("contextual word senses", () => {
  const input = {
    lang: "ja",
    sentence: "時の敏腕弁護士先生ほどでは",
    selected: "敏腕弁護士先生",
    offset: 2,
    context: "",
  };
  const words = [
    { word: "敏腕", selected: "敏腕", meaning: "skillful" },
    { word: "弁護士", selected: "弁護士", meaning: "lawyer" },
    {
      word: "先生",
      selected: "先生",
      senses: ["teacher", "honorific for a professional"],
    },
  ];
  it.each([
    [2, "honorific for a professional"],
    [0, undefined],
    [3, undefined],
    ["teacher", undefined],
    [1.5, undefined],
  ])(
    "only renders a dictionary gloss supported by its index (%s)",
    async (choice, expected) => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({
          meaning: "skilled lawyer",
          senses: [null, null, choice],
        }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      try {
        const result = await explainSelection(input, words);
        expect(result.text).toBe("skilled lawyer");
        expect(result.words[2].meaning).toBe(expected);
        expect(chat).toHaveBeenCalledTimes(1);
        expect(
          JSON.parse(chat.mock.calls[0][0].messages[1].content).words[2].senses,
        ).toEqual(words[2].senses);
      } finally {
        chat.mockRestore();
      }
    },
  );

  it.each([
    ["で", 5, 0, "reader-phrase", "でしょう", 5],
    ["し", 6, 1, "reader-phrase", "でしょう", 5],
    ["で", 5, 1, "reader-fragment", "で", 5],
    ["で", 0, 0, "reader-fragment", "で", 0],
  ] as const)(
    "looks up the verified enclosing word for %s at %i (within %i)",
    async (selected, offset, within, label, subject, start) => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({
          meaning: "I wonder",
          uses: [{ word: "でしょう", gloss: "tentative" }],
        }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      const word = { word: "でしょう", selected, selectedOffset: within };
      try {
        const result = await explainSelection(
          {
            lang: "ja",
            sentence: "何と言うのでしょう？",
            context: "",
            selected,
            offset,
          },
          [word],
        );
        const request = chat.mock.calls[0][0];
        expect(request.label).toBe(label);
        const data = JSON.parse(request.messages[1].content);
        expect(data).toMatchObject({ selected: subject, offset: start });
        expect(data.words[0].selected).toBe(subject);
        expect(result.words[0]).toMatchObject(word);
      } finally {
        chat.mockRestore();
      }
    },
  );

  it.each([
    ["ja-JP", "言う", "う", "何と言うのでしょう？", "What do you call it?"],
    ["es", "cuenta", "cue", "La cuenta, por favor.", "The bill, please."],
  ])(
    "grounds clipped words in the displayed %s translation",
    async (lang, word, selected, sentence, sentenceTranslation) => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({ meaning: "Meaning", fragment: "Clipped word" }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      try {
        await explainSelection(
          {
            lang,
            sentence,
            selected,
            offset: sentence.indexOf(selected),
            context: "before\n[SELECTED LINE]\nafter",
            sentenceTranslation,
          },
          [{ word, selected }],
        );
        const request = chat.mock.calls[0][0];
        expect(request.label).toBe("reader-fragment");
        expect(JSON.parse(request.messages[1].content)).toMatchObject({
          sentenceTranslation,
          sentence,
          context: "before\n[SELECTED " + "LINE]\nafter",
        });
        expect(request.messages[0].content.includes("でしょう")).toBe(
          lang === "ja-JP",
        );
      } finally {
        chat.mockRestore();
      }
    },
  );
  it(
    "uses the verified word boundaries " +
      "and explains only the matching " +
      "word",
    async () => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({
          meaning: "What is it called?",
          fragment: "The clipped character is a verb stem.",
          senses: [2, null, null],
          uses: [
            { word: "言う", gloss: "unverified alternative" },
            { word: "の", gloss: "explanatory particle" },
            { word: "で", gloss: "instrument particle" },
          ],
        }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      try {
        const result = await explainSelection(
          {
            lang: "ja",
            sentence: "何と言うのでしょう？",
            selected: "うので",
            offset: 3,
            context: "",
            sentenceTranslation: "What do you call it?",
          },
          [
            {
              word: "言う",
              selected: "う",
              selectedOffset: 1,
              senses: ["to say", "to call"],
            },
            { word: "の", selected: "の" },
            { word: "でしょう", selected: "で", selectedOffset: 0 },
          ],
        );
        expect(result.text).toBe("What is it called?");
        expect(result.words.map((w) => w.meaning)).toEqual([
          "to call",
          "explanatory particle",
          undefined,
        ]);
      } finally {
        chat.mockRestore();
      }
    },
  );
  it(
    "recovers a gloss after omitted " +
      "placeholders and retries missing " +
      "ones",
    async () => {
      const words = [
        { word: "言う", selected: "う", selectedOffset: 1, meaning: "to call" },
        { word: "の", selected: "の" },
        { word: "でしょう", selected: "で", selectedOffset: 0 },
      ];
      const input = {
        lang: "ja",
        sentence: "何と言うのでしょう？",
        selected: "うので",
        offset: 3,
        context: "",
      };
      const uses = [
        { word: "の", gloss: "asks for an explanation" },
        { word: "でしょう", gloss: "softens the question" },
      ];
      const response = (uses: unknown[]) => ({
        text: JSON.stringify({ meaning: "What is this called?", uses }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      const chat = vi
        .spyOn(api, "aiChat")
        .mockResolvedValueOnce(response(uses.slice(0, 1)))
        .mockResolvedValueOnce(response(uses));
      try {
        const result = await explainSelection(input, words);
        expect(chat).toHaveBeenCalledTimes(2);
        expect(result.words.map((part) => part.meaning)).toEqual([
          "to call",
          "asks for an explanation",
          "softens the question",
        ]);
      } finally {
        chat.mockRestore();
      }
    },
  );

  it(
    "recognizes a unique dictionary synonym " +
      "when the provider skips indices",
    async () => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({
          meaning: "What is it called?",
          uses: [{ word: "言う", gloss: "to call" }],
        }),
        provider: "fixture",
        model: "test",
        truncated: false,
      });
      try {
        const words = [
          {
            word: "言う",
            selected: "う",
            selectedOffset: 1,
            senses: ["to say, to utter", "to name, to call"],
          },
        ];
        const reply = await explainSelection(input, words);
        expect(reply.words[0].meaning).toBe("to name, to call");
        expect(chat).toHaveBeenCalledTimes(1);
        words[0].senses.push("to call, to summon");
        const ambiguous = await explainSelection(input, words);
        expect(ambiguous.words[0].meaning).toBeUndefined();
        expect(chat).toHaveBeenCalledTimes(3);
      } finally {
        chat.mockRestore();
      }
    },
  );

  it(
    "keeps a usable translation if an " + "optional gloss retry is offline",
    async () => {
      const chat = vi
        .spyOn(api, "aiChat")
        .mockResolvedValueOnce({
          text: JSON.stringify({ meaning: "What is it called?" }),
          provider: "fixture",
          model: "test",
          truncated: false,
        })
        .mockRejectedValueOnce(new TypeError("Offline"));
      try {
        const reply = await explainSelection(input, [
          { word: "言う", selected: "う", selectedOffset: 1 },
        ]);
        expect(reply.text).toBe("What is it called?");
        expect(chat).toHaveBeenCalledTimes(2);
      } finally {
        chat.mockRestore();
      }
    },
  );

  it.each([
    ["弁護士", "護士", true],
    ["弁護士", "弁護士", false],
    ["先生", "護士", false],
  ])(
    "includes a boundary only for a grounded clipped word (%s, %s)",
    async (sourceWord, selected, clipped) => {
      const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
        text: JSON.stringify({
          meaning: "lawyer",
          sourceWord,
          fragment: "Part of bengoshi.",
        }),
        truncated: false,
        model: "test",
        provider: "fixture",
      });
      try {
        const result = await explainSelection(
          { ...input, selected, offset: input.sentence.indexOf(selected) },
          [{ word: selected, selected, uncertainBoundary: true }],
        );
        expect(result.text.includes("Part of bengoshi.")).toBe(clipped);
        expect(chat.mock.calls[0][0].label).toBe("reader-phrase");
      } finally {
        chat.mockRestore();
      }
    },
  );
});

it("fills only exact missing surface readings", async () => {
  const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
    text: JSON.stringify({
      meaning: "two people at work",
      readings: [
        { word: "二人", kana: "フタリ" },
        { word: "が", kana: "は" },
        { word: "朝", kana: "あさ" },
        { word: "出勤", kana: "出勤" },
      ],
    }),
    model: "test",
    provider: "fixture",
    truncated: false,
  });
  try {
    const sentence = "二人が午後出勤";
    const result = await explainSelection(
      { lang: "ja", sentence, selected: sentence, offset: 0, context: "" },
      ["二人", "が", "午後", "出勤"].map((word) => ({
        word,
        selected: word,
        reading: word === "が" ? "が" : undefined,
      })),
    );
    expect(result.words.map((w) => w.reading)).toEqual([
      "ふたり",
      "が",
      undefined,
      undefined,
    ]);
  } finally {
    chat.mockRestore();
  }
});
