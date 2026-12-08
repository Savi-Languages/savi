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
        "こういうのを…\n何と言うのでしょう？\nうっ… うっ…",
        "sentence",
      );
    } finally {
      translate.mockRestore();
    }
  });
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
