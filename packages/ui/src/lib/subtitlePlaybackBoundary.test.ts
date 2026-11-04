import { describe, expect, it, vi } from "vitest";
import {
  SubtitlePlaybackBoundary,
  type BoundaryAudio,
} from "./subtitlePlaybackBoundary";

function audio(overrides: Partial<BoundaryAudio> = {}) {
  return {
    currentTime: 0,
    ended: false,
    pause: vi.fn(),
    setPlaybackBoundary: vi.fn(),
    ...overrides,
  } satisfies BoundaryAudio;
}

describe("SubtitlePlaybackBoundary", () => {
  it(
    "stops HTML audio at the exact subtitle end and clears the one-shot " +
      "boundary",
    () => {
      const clip = new SubtitlePlaybackBoundary();
      const element = audio();
      clip.arm(element, 1200);
      element.currentTime = 1.21;

      expect(clip.stopIfReached(element)).toBe(1200);
      expect(element.pause).toHaveBeenCalledOnce();
      expect(element.currentTime).toBe(1.21);
      expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(1, 1200);
      expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(2, null);
    },
  );

  it(
    "reserves repeated native ended events for the clip until playback " +
      "resumes",
    () => {
      const clip = new SubtitlePlaybackBoundary();
      const element = audio({ currentTime: 1.2, ended: true });
      clip.arm(element, 1200);

      expect(clip.stopIfReached(element)).toBe(1200);
      expect(element.pause).not.toHaveBeenCalled();
      expect(element.setPlaybackBoundary).toHaveBeenCalledTimes(1);
      expect(clip.finishEnded(element)).toBe(1200);
      expect(element.setPlaybackBoundary).toHaveBeenLastCalledWith(null);
      expect(element.currentTime).toBe(1.2);
      // Android can publish the same ended=true boundary snapshot more than
      // once. Every copy still belongs to the subtitle boundary, not the
      // episode.
      expect(clip.finishEnded(element)).toBe(1200);

      clip.observePlay();
      expect(clip.finishEnded(element)).toBeNull();
    },
  );

  it("replaces or clears an earlier subtitle boundary", () => {
    const clip = new SubtitlePlaybackBoundary();
    const element = audio();
    clip.arm(element, 1200);
    clip.arm(element, 2400);
    clip.clear(element);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(1, 1200);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(2, null);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(3, 2400);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(4, null);
  });
});
