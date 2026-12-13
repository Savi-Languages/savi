import { describe, expect, it, vi } from "vitest";
import { api } from "./instances";
import { ApiError } from "./api";
import {
  explainSelection,
  readerAnswer,
  readingContext,
  sentenceTranslation,
} from "./readerAssistant";

describe("context for reading assistance", () => {
  it("translates the cue separately from neighbouring dialogue", async () => {
    const translate = vi.spyOn(api, "translate").mockResolvedValue({
      text: "What do you call it?",
      provider: "fixture",
    });
    try {
      const context = "こういうのを…\n[SELECTED LINE]\nうっ… うっ…";
      await expect(
        sentenceTranslation("reader-test", {
          lang: "ja",
          sentence: "何と言うのでしょう？",
          context,
        }),
      ).resolves.toBe("What do you call it?");
      expect(translate).toHaveBeenCalledWith(
        "何と言うのでしょう？",
        "en",
        "ja",
        JSON.stringify({ before: ["こういうのを…"], after: ["うっ… うっ…"] }),
        "sentence",
      );
    } finally {
      translate.mockRestore();
    }
  });
  it.each([
    ["hello\n[SELECTED LINE]\nhello", undefined],
    ["\n[SELECTED LINE]\nnext", { before: [], after: ["next"] }],
    ["previous\n[SELECTED LINE]\n", { before: ["previous"], after: [] }],
    ["previous\nhello\nnext", { nearby: ["previous", "next"] }],
  ] as const)(
    "sends only neighbouring cues for %s",
    async (context, expected) => {
      const translate = vi.spyOn(api, "translate").mockResolvedValue({
        text: "Hello.",
        provider: "fixture",
      });
      try {
        await sentenceTranslation("context-boundaries", {
          lang: "en",
          sentence: "hello",
          context,
        });
        expect(translate).toHaveBeenCalledWith(
          "hello",
          "en",
          "en",
          expected && JSON.stringify(expected),
          "sentence",
        );
      } finally {
        translate.mockRestore();
      }
    },
  );
  it(
    "keeps the following dialogue when the " +
      "previous passage exceeds the budget",
    () => {
      const lines = [
        { text: "猫".repeat(9000) },
        { text: "そうですか。" },
        { text: "傘は？" },
      ];
      expect(readingContext(lines, 1, false)).toBe("\n[SELECTED LINE]\n傘は？");
      expect(readingContext(lines, 2, false)).toBe(
        "そうですか。\n[SELECTED LINE]\n",
      );
    },
  );
  it("retries truncated answers once", async () => {
    const chat = vi.spyOn(api, "aiChat");
    const ok = {
      text: JSON.stringify({
        meaning: "rain",
        fragment: "Unrequested boundary boilerplate",
      }),
      truncated: false,
      model: "m",
      provider: "p",
    };
    chat.mockResolvedValueOnce({ ...ok, text: "rai", truncated: true });
    chat.mockResolvedValueOnce(ok);
    try {
      await expect(
        readerAnswer("phrase", {
          lang: "ja",
          sentence: "雨。",
          selected: "雨",
          context: "",
        }),
      ).resolves.toBe("rain");
      expect(chat.mock.calls[1][0].maxTokens).toBeGreaterThan(
        chat.mock.calls[0][0].maxTokens!,
      );
    } finally {
      chat.mockRestore();
    }
  });
  it("retries with nearby lines and the original range", async () => {
    const chat = vi
      .spyOn(api, "aiChat")
      .mockRejectedValueOnce(new ApiError(502, "provider unavailable"))
      .mockResolvedValueOnce({
        text: JSON.stringify({ meaning: "major’s" }),
        truncated: false,
        provider: "fixture",
        model: "test",
      });
    try {
      const context = readingContext(
        Array.from({ length: 40 }, (_, i) => ({ text: String(i) })),
        20,
        true,
      );
      const input = {
        lang: "ja",
        sentence: "少佐の瞳",
        selected: "佐の",
        offset: 1,
        context,
      };
      await expect(readerAnswer("phrase", input)).resolves.toBe("major’s");
      const retry = JSON.parse(chat.mock.calls[1][0].messages[1].content);
      expect(retry).toMatchObject({
        sentence: input.sentence,
        selected: input.selected,
        offset: 1,
      });
      expect(retry.context.split("\n")).toEqual([
        "16",
        "17",
        "18",
        "19",
        "[SELECTED LINE]",
        "21",
        "22",
        "23",
        "24",
      ]);
    } finally {
      chat.mockRestore();
    }
  });
  it("keeps the target separate and surrounding lines in episode order", () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ text: "line " + i }));
    const near = readingContext(lines, 10, false).trim().split("\n");
    expect(near).toHaveLength(9);
    expect(near[0]).toBe("line 6");
    expect(near[4]).toBe("[SELECTED LINE]");
    const full = readingContext(lines, 10, true);
    expect(full).toContain("line 0\nline 1");
    expect(full).toContain("line 18\nline 19");
    expect(full).not.toContain("line 10");
    const large = Array.from({ length: 200 }, () => ({
      text: "猫".repeat(500),
    }));
    expect(
      new TextEncoder().encode(readingContext(large, 99, true)).length,
    ).toBeLessThan(24100);
  });
  it.each([
    "Here are menu recommendations.",
    '{"scope":"outside","answer":"unrelated answer"}',
    '{"scope":"passage","quote":"invented","answer":"unrelated answer"}',
    "null",
  ])("keeps unsupported answers out of the passage chat", async (text) => {
    const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
      text,
      truncated: false,
      provider: "fixture",
      model: "test",
    });
    try {
      const result = await readerAnswer(
        "question",
        {
          lang: "ja",
          sentence: "雨です。",
          context: "",
        },
        [],
        "What can I get from McDonald's?",
      );
      expect(result).toContain("I can help with this passage");
    } finally {
      chat.mockRestore();
    }
  });
  it("sends the selection, source line, question and history", async () => {
    const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
      text: JSON.stringify({
        scope: "passage",
        quote: "少佐",
        answer: "The major’s",
      }),
      truncated: false,
      provider: "fixture",
      model: "test",
    });
    try {
      await readerAnswer(
        "question",
        {
          lang: "ja",
          sentence: "少佐の瞳",
          context: "before\n[SELECTED LINE]\nafter",
          selected: "佐の",
          offset: 1,
        },
        [{ role: "assistant", content: "It spans two words." }],
        "How is it read?",
      );
      const body = chat.mock.calls[0][0];
      expect(JSON.parse(body.messages[1].content)).toMatchObject({
        selected: "佐の",
        offset: 1,
        sentence: "少佐の瞳",
        conversation: [{ role: "assistant", content: "It spans two words." }],
        question: "How is it read?",
      });
    } finally {
      chat.mockRestore();
    }
  });

  it("accepts a grounded usage example after an unrelated turn", async () => {
    const sentence = "何と言うのでしょう？";
    const answer = "For example, この料理は何と言いますか。";
    const chat = vi.spyOn(api, "aiChat").mockResolvedValue({
      text: JSON.stringify({ scope: "passage", quote: sentence, answer }),
      truncated: false,
      provider: "fixture",
      model: "test",
    });
    try {
      await expect(
        readerAnswer(
          "question",
          { lang: "ja", sentence, context: "" },
          [{ role: "user", content: "What can I get at a restaurant?" }],
          "Could I use this pattern to ask what a dish is called?",
        ),
      ).resolves.toBe(answer);
      expect(chat).toHaveBeenCalledTimes(1);
    } finally {
      chat.mockRestore();
    }
  });
});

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
