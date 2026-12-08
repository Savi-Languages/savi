import { expect, it } from "vitest";
import { captionDialoguePositions } from "./captionDialogue";

it("holds the last voiced caption through effects, music and gaps", () => {
  const texts = [
    "♪～",
    "（エンジン音）",
    "（明墨）では",
    "（パトカーのサイレン）",
    "（笑い声）",
    "…",
    "♪ また会おう ♪",
    "［場内放送］帰ってきて",
    "（どうしよう）",
    "ー",
    "（録画開始音）いらっしゃい",
  ];
  const lines = texts.map((text, n) => ({ text, startMs: n * 1000 }));
  expect(captionDialoguePositions(lines, "ja-JP")).toEqual([
    -1, -1, 2, 2, 2, 2, 6, 7, 8, 8, 10,
  ]);
});

it("ignores untimed words and preserves dialogue around captions", () => {
  const lines = [
    { text: "Prologue" },
    { text: "[music]", startMs: 0 },
    { text: "[Anna] Where are you?", startMs: 2000 },
    { text: "[applause] [laughter]", startMs: 3000 },
    { text: "missing audio" },
    { text: "(I remember.)", startMs: 4000 },
    { text: "[an incomplete sentence", startMs: 5000 },
    { text: "2", startMs: 6000 },
  ];
  expect(captionDialoguePositions(lines, "en")).toEqual([
    -1, -1, 2, 2, 2, 5, 6, 7,
  ]);
});
