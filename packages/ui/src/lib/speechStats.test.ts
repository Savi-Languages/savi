import { describe, expect, it } from "vitest";
import {
  countSpokenTokens,
  SpeechAccumulator,
} from "@savi/shared/speech-stats";

describe("countSpokenTokens", () => {
  it("counts raw whitespace tokens, the show-simulation WPM convention", () => {
    expect(countSpokenTokens("¿Qué  hora es?")).toBe(3);
    expect(countSpokenTokens("  ")).toBe(0);
    expect(countSpokenTokens("una\nlínea\tpartida")).toBe(3);
  });
});

describe("SpeechAccumulator", () => {
  it("sums heard-line durations and tokens until drained", () => {
    const acc = new SpeechAccumulator();
    acc.addLine({ startMs: 0, endMs: 2_000, text: "hola qué tal" });
    acc.addLine({ startMs: 5_000, endMs: 8_500, text: "todo bien" });

    expect(acc.drain()).toEqual({ speakingMs: 5_500, spokenTokenCount: 5 });
  });

  it("drain resets, so each session chunk gets only its own speech", () => {
    const acc = new SpeechAccumulator();
    acc.addLine({ startMs: 0, endMs: 1_000, text: "uno" });
    acc.drain();
    acc.addLine({ startMs: 1_000, endMs: 3_000, text: "dos tres" });

    expect(acc.drain()).toEqual({ speakingMs: 2_000, spokenTokenCount: 2 });
  });

  it("returns undefined until BOTH halves are positive", () => {
    // A WPM datum needs both; the server drops a lone half anyway, so don't
    // send one. Degenerate lines (zero span, empty text) contribute nothing.
    const empty = new SpeechAccumulator();
    expect(empty.drain()).toBeUndefined();

    const zeroSpan = new SpeechAccumulator();
    zeroSpan.addLine({ startMs: 1_000, endMs: 1_000, text: "palabra" });
    expect(zeroSpan.drain()).toBeUndefined();

    const blankText = new SpeechAccumulator();
    blankText.addLine({ startMs: 0, endMs: 1_000, text: "  " });
    expect(blankText.drain()).toBeUndefined();
  });
});
