import { expect, it, vi } from "vitest";
import { setPlaybackBoundary } from "./playbackBoundary";

it("replaces and disarms a metadata cue on the same media clock", () => {
  class Cue {
    pauseOnExit = false;
    track: { removeCue(cue: Cue): void } | null = null;
    constructor(
      readonly startTime: number,
      readonly endTime: number,
    ) {}
  }
  const cues = new Set<Cue>();
  const track = {
    mode: "disabled",
    addCue(cue: Cue) {
      cue.track = this;
      cues.add(cue);
    },
    removeCue(cue: Cue) {
      cue.track = null;
      cues.delete(cue);
    },
  };
  const addTextTrack = vi.fn(() => track);
  const audio = { addTextTrack } as unknown as HTMLAudioElement;
  vi.stubGlobal("VTTCue", Cue);
  try {
    setPlaybackBoundary(audio, 500);
    setPlaybackBoundary(audio, 1750);
    expect([...cues]).toMatchObject([
      {
        pauseOnExit: true,
        startTime: 0,
        endTime: 1.75,
      },
    ]);
    expect(track.mode).toBe("hidden");
    setPlaybackBoundary(audio, null);
    expect(cues.size).toBe(0);
    expect(addTextTrack).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves the media boundary with the Android or iOS player", () => {
  const boundary = vi.fn();
  const audio = {
    setPlaybackBoundary: boundary,
  } as unknown as HTMLAudioElement;
  setPlaybackBoundary(audio, 2100);
  setPlaybackBoundary(audio, null);
  expect(boundary.mock.calls).toEqual([[2100], [null]]);
});
