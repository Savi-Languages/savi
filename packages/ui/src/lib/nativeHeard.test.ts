import { expect, it } from "vitest";
import {
  configureNativeHeard,
  ownsNativeHeard,
  playbackHeardCues,
} from "./playbackElement";
it("does not suppress JS without per-player native confirmation", () => {
  configureNativeHeard(true);
  expect(ownsNativeHeard(null)).toBe(false);
  expect(ownsNativeHeard({} as HTMLAudioElement)).toBe(false);
  const audio = { ownsHeard: () => true } as unknown as HTMLAudioElement;
  expect(ownsNativeHeard(audio)).toBe(true);
  configureNativeHeard(false);
  expect(ownsNativeHeard(audio)).toBe(false);
});
it("keeps explicit ends and clips overlap without crediting gaps", () => {
  expect(
    playbackHeardCues([
      { index: 0, startMs: 0, endMs: 3000, text: "猫" },
      { index: 1, startMs: 2000, endMs: 4000, text: "犬" },
      { index: 2, startMs: 6000, endMs: 7000, text: "鳥" },
    ]).map((cue) => [cue.startMs, cue.endMs]),
  ).toEqual([
    [0, 2000],
    [2000, 4000],
    [6000, 7000],
  ]);
});
it(
  "preserves the original half-cue threshold when overlap clips its credit " +
    "window",
  () => {
    const cues = playbackHeardCues([
      { index: 0, startMs: 0, endMs: 10000, text: "猫" },
      { index: 1, startMs: 1000, endMs: 2000, text: "犬" },
    ]);
    expect(cues[0]).toEqual({
      index: 0,
      startMs: 0,
      endMs: 1000,
      text: "猫",
      durationMs: 10000,
    });
  },
);
