// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResolvedLine } from "../../lib/encounterLine";
import { flip, startSession } from "../../lib/reviewSession";
import { useReviewKeyboard } from "./useReviewKeyboard";

afterEach(() => {
  cleanup();
  localStorage.removeItem("savi.frontAudio");
});

function openCard(direction: "comprehension" | "production", canSpeak = true) {
  const session = startSession([
    {
      lemma: "nube",
      direction,
      urgency: 1,
      senses: [
        {
          senseKey: "cloud",
          gloss: "cloud",
          generated: false,
          urgency: 1,
          retrievability: 0.5,
        },
      ],
    },
  ]);
  const line = { text: "Una nube." } as ResolvedLine;
  const playWord = vi.fn();
  const playLine = vi.fn();
  const { rerender } = renderHook(
    (current: typeof session) =>
      useReviewKeyboard({
        phase: { name: "review", session: current },
        presentedFor: () => ({ context: null, line }),
        playWord,
        playLine,
        canSpeak,
        resolving: false,
        reveal: vi.fn(),
        applyRate: vi.fn(),
        applyUndo: vi.fn(),
      }),
    { initialProps: session },
  );
  const key = (key: string) => fireEvent.keyDown(window, { key });
  return {
    playWord,
    playLine,
    key,
    line,
    reveal: () => rerender(flip(session)),
  };
}

it("P plays the word and O the sentence when both are available", () => {
  const { playWord, playLine, key, line } = openCard("comprehension");
  key("P");
  key("o");
  expect(playWord).toHaveBeenCalledWith("nube");
  expect(playLine).toHaveBeenCalledOnce();
  expect(playLine).toHaveBeenCalledWith(line, undefined);
});

it("keeps the recorded line available without a word voice", () => {
  const { playWord, playLine, key } = openCard("comprehension", false);
  key("p");
  expect(playWord).not.toHaveBeenCalled();
  expect(playLine).toHaveBeenCalledOnce();
});

it.each(["production", "comprehension"] as const)(
  "respects the %s audio guard until reveal",
  (direction) => {
    if (direction === "comprehension")
      localStorage.setItem("savi.frontAudio", "off");
    const { playWord, playLine, key, reveal } = openCard(direction);
    key("p");
    key("O");
    expect(playWord).not.toHaveBeenCalled();
    expect(playLine).not.toHaveBeenCalled();
    reveal();
    key("p");
    key("O");
    expect(playWord).toHaveBeenCalledOnce();
    expect(playLine).toHaveBeenCalledOnce();
  },
);
