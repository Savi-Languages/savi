import { describe, it, expect } from "vitest";
import {
  cleanTranscript,
  transcriptDocument,
  prepareSamples,
} from "./transcriptionResult";
describe("native transcript preparation", () => {
  it("removes non-speech annotations including truncated spans", () => {
    expect(cleanTranscript("Hola [INAUDIBLE] (risas) qué tal ♪")).toBe(
      "Hola qué tal",
    );
    expect(cleanTranscript("Bueno [INAUDIBLE")).toBe("Bueno");
  });
  it("rejects silence before inference and excessive duration", () => {
    expect(() => prepareSamples([new Float32Array(16000)], 16000)).toThrow(
      /speech/i,
    );
    expect(() =>
      prepareSamples([new Float32Array(16000 * 901)], 16000),
    ).toThrow(/fifteen/i);
  });
  it(
    "uses finite ordered clip-bounded segments and no annotation-only " +
      "sentences",
    () => {
      const doc = transcriptDocument(
        [
          { text: "[BLANK_AUDIO]", startMs: 0, endMs: 50 },
          { text: "こんにちは", startMs: 50, endMs: 9000 },
          { text: "bad", startMs: 5000, endMs: 100 },
        ],
        "hello.wav",
        "ja",
        3000,
      );
      expect(doc.sentences).toEqual([
        { text: "こんにちは", startMs: 50, endMs: 3000 },
      ]);
    },
  );
  it("rejects an empty or invalid transcript", () => {
    expect(() =>
      transcriptDocument(
        [{ text: "(music)", startMs: 0, endMs: 100 }],
        "test.wav",
        "en",
        1000,
      ),
    ).toThrow(/speech/i);
  });
});
