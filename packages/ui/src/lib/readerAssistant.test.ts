import { describe, expect, it, vi } from "vitest";
import { api } from "./instances";
import { ApiError } from "./api";
import {
  readerAnswer,
  readingContext,
  sentenceTranslation,
} from "./readerAssistant";

describe("context for reading assistance", () => {
  it("isolates translation caches while allowing token renewal", async () => {
    const previous = api.token;
    const translate = vi
      .spyOn(api, "translate")
      .mockResolvedValueOnce({ text: "First answer", provider: "fixture" })
      .mockResolvedValueOnce({ text: "Second answer", provider: "fixture" });
    const read = () =>
      sentenceTranslation("shared-test", {
        lang: "ja",
        sentence: "雨です。",
        context: "",
      });
    try {
      api.setToken("dev:reader-one");
      await expect(read()).resolves.toBe("First answer");
      const subject = btoa(JSON.stringify({ sub: "reader-one" }));
      api.setToken("fixture." + subject + ".renewed");
      await expect(read()).resolves.toBe("First answer");
      expect(translate).toHaveBeenCalledTimes(1);
      api.setToken("dev:reader-two");
      await expect(read()).resolves.toBe("Second answer");
      expect(translate).toHaveBeenCalledTimes(2);
    } finally {
      translate.mockRestore();
      api.setToken(previous ?? "");
    }
  });

  it("does not retry translation after an account switch", async () => {
    const previous = api.token;
    const translate = vi.spyOn(api, "translate").mockImplementation(() => {
      api.setToken("dev:reader-two");
      throw new ApiError(503, "Offline", "fixture");
    });
    try {
      api.setToken("dev:reader-one");
      await expect(
        sentenceTranslation("switch-test", {
          lang: "ja",
          sentence: "雨です。",
          context: "Before\n[SELECTED LINE]\nAfter",
        }),
      ).rejects.toThrow("Account changed");
      expect(translate).toHaveBeenCalledTimes(1);
    } finally {
      translate.mockRestore();
      api.setToken(previous ?? "");
    }
  });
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
  it("does not repeat a question at a different server", async () => {
    const original = api.baseUrl;
    const chat = vi.spyOn(api, "aiChat").mockImplementation(async () => {
      api.setBaseUrl("https://other.example.test");
      return { text: "", truncated: true, provider: "fixture", model: "test" };
    });
    try {
      await expect(
        readerAnswer(
          "question",
          { lang: "ja", sentence: "雨です。", context: "" },
          [],
          "What does this mean?",
        ),
      ).rejects.toThrow("Account changed");
      expect(chat).toHaveBeenCalledTimes(1);
    } finally {
      api.setBaseUrl(original);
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
