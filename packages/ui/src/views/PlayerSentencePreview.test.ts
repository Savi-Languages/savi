import { expect, it, vi } from "vitest";
import { playPlayerSentence } from "./PlayerView";
import { SentencePreview } from "../lib/sentencePreview";
import { SubtitlePlaybackBoundary } from "../lib/subtitlePlaybackBoundary";

it(
  "hands off the tapped-cue boundary before replay can receive stale " +
    "native positions",
  async () => {
    const boundary = new SubtitlePlaybackBoundary();
    const audio = {
      currentTime: 4.3,
      paused: true,
      ended: false,
      pause: vi.fn(),
      setPlaybackBoundary: vi.fn(),
      play: vi.fn(async () => {}),
    };
    boundary.arm(audio, 3300);
    const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
    await playPlayerSentence(preview, boundary, 2000, 5000);
    expect(audio.currentTime).toBe(1.65);
    // Native pause/seek acknowledgements can carry the old clock after Play.
    audio.currentTime = 4.3;
    expect(boundary.stopIfReached(audio)).toBeNull();
    // deliberate preview pre-pause only
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(audio.setPlaybackBoundary).toHaveBeenLastCalledWith(5200);
    audio.currentTime = 2.1;
    audio.paused = false;
    preview.tick(true);
    audio.currentTime = 5;
    preview.tick(true);
    expect(audio.pause).toHaveBeenCalledTimes(1);
    audio.currentTime = 5.2;
    preview.tick(true);
    expect(audio.pause).toHaveBeenCalledTimes(2);
    await playPlayerSentence(preview, boundary, 2000, 2250, "word");
    expect(audio.currentTime).toBe(2);
    expect(audio.setPlaybackBoundary).toHaveBeenLastCalledWith(2250);
  },
);
