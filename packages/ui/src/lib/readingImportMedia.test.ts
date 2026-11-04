import { it, expect } from "vitest";
import { readingFromTranscript } from "./readingImportMedia";
it(
  "preserves uncertain transcription as untimed text instead of invented " +
    "end times",
  () => {
    const doc = readingFromTranscript(
      {
        text: "猫。犬。",
        chunks: [
          { text: "猫。", timestamp: [0, 1] },
          { text: "犬。", timestamp: [1, null] },
        ],
      },
      "audio.mp3",
      "ja",
    );
    expect(doc.sentences).toEqual([
      { text: "猫。", startMs: 0, endMs: 1000 },
      { text: "犬。" },
    ]);
  },
);
it("rejects blank or reversed transcription ordering", () => {
  expect(() => readingFromTranscript({ text: "" }, "a.mp3", "ja")).toThrow();
  expect(() =>
    readingFromTranscript(
      {
        text: "ab",
        chunks: [
          { text: "a", timestamp: [5, 6] },
          { text: "b", timestamp: [1, 2] },
        ],
      },
      "a.mp3",
      "ja",
    ),
  ).toThrow();
});
import { afterEach, vi } from "vitest";
import {
  configureReadingTranscription,
  transcribeReadingAudio,
  readingDefaultModel,
  READING_MODELS,
} from "./readingImportMedia";
afterEach(() => configureReadingTranscription(null));
it(
  "delegates transcription to the native host without creating a browser " +
    "worker",
  async () => {
    const doc = readingFromTranscript({ text: "Hello" }, "hello.wav", "en"),
      transcribe = vi.fn().mockResolvedValue(doc);
    configureReadingTranscription({
      models: [{ id: "native-tiny", label: "Tiny" }],
      description: "Local",
      transcribe,
    });
    const signal = new AbortController().signal,
      file = new File(["audio"], "hello.wav"),
      progress = vi.fn();
    expect(readingDefaultModel()).toBe("native-tiny");
    expect(READING_MODELS).toHaveLength(1);
    expect(
      await transcribeReadingAudio(file, "en", "native-tiny", progress, signal),
    ).toBe(doc);
    expect(transcribe).toHaveBeenCalledWith(
      file,
      "en",
      "native-tiny",
      progress,
      signal,
    );
    configureReadingTranscription(null);
    expect(readingDefaultModel()).toBe("Xenova/whisper-small");
  },
);
