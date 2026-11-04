import { expect, it } from "vitest";
import { readingCardAudio } from "./readingCardAudio";

it(
  "uses original word timing for word cards, sentence timing for sentence " +
    "cards",
  () => {
    const sentence = { text: "猫です。", startMs: 500, endMs: 4000 };
    const word = { text: "猫", startMs: 700, endMs: 1100 };
    expect(readingCardAudio(sentence, word, "word")).toEqual({
      kind: "word",
      startMs: 700,
      endMs: 1100,
    });
    expect(readingCardAudio(sentence, word, "sentence")).toEqual({
      kind: "sentence",
      startMs: 500,
      endMs: 4000,
    });
  },
);
it(
  "honestly falls back to sentence audio when precise word timing is " +
    "unavailable or invalid",
  () => {
    const sentence = { text: "猫です。", startMs: 500, endMs: 4000 };
    for (const word of [
      { text: "猫" },
      { text: "猫", startMs: 700, endMs: 500 },
      { text: "猫", startMs: 0, endMs: 5000 },
    ]) {
      expect(readingCardAudio(sentence, word, "word")?.kind).toBe("sentence");
    }
    expect(
      readingCardAudio({ text: "猫です。" }, { text: "猫" }, "word"),
    ).toBeNull();
  },
);
