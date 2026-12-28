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
  it.each(["settled", "cleared", "resumed", "native", "unseekable"])(
    "a late decoder stop corrects only the original HTML pause (%s)",
    (mode) => {
      const clip = new SubtitlePlaybackBoundary();
      const element = {
        ...audio({
          setPlaybackBoundary: mode === "native" ? vi.fn() : undefined,
          seekable: { length: 1, start: () => 0, end: () => 5 },
        }),
        paused: true,
        seeking: true,
      };
      clip.arm(element, 3200);
      element.currentTime = 3.24;
      clip.stopIfReached(element, vi.fn());
      const seek = vi.fn();
      clip.confirmPause(element, seek);
      expect(seek).not.toHaveBeenCalled();
      element.seeking = false;
      if (mode === "cleared") clip.clear(element);
      if (mode === "resumed") clip.observePlay();
      if (mode === "unseekable") element.seekable = undefined;
      clip.confirmPause(element, seek);
      clip.confirmPause(element, seek);
      expect(seek.mock.calls).toEqual(mode === "settled" ? [[3200]] : []);
    },
  );

  it("leaves native positioning to the engine and clears the boundary", () => {
    const clip = new SubtitlePlaybackBoundary();
    const element = audio({
      seekable: { length: 1, start: () => 0, end: () => 6 },
    });
    clip.armForDefinition(element, 1200);
    element.currentTime = 1.21;
    const seek = vi.fn();
    expect(clip.stopIfReached(element, seek)).toBe(1200);
    expect(seek).not.toHaveBeenCalled();
    expect(element.pause).toHaveBeenCalledOnce();
    expect(element.currentTime).toBe(1.21);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(1, 1200);
    expect(element.setPlaybackBoundary).toHaveBeenNthCalledWith(2, null);
  });

  it("pauses in place for an old line, without arming a rewind", () => {
    const clip = new SubtitlePlaybackBoundary();
    const element = audio({ currentTime: 4 });
    const seek = vi.fn();
    clip.armForDefinition(element, 1200);
    expect(element.pause).toHaveBeenCalledOnce();
    expect(element.setPlaybackBoundary).not.toHaveBeenCalled();
    expect(clip.stopIfReached(element, seek)).toBeNull();
    expect(seek).not.toHaveBeenCalled();
  });

  it("does not scrub an unseekable HTML stream or an explicit seek", () => {
    const clip = new SubtitlePlaybackBoundary();
    const element = audio({
      setPlaybackBoundary: undefined,
      seekable: { length: 0, start: vi.fn(), end: vi.fn() },
    });
    const seek = vi.fn();
    clip.armForDefinition(element, 1200);
    element.currentTime = 1.4;
    expect(clip.stopIfReached(element, seek)).toBe(1200);
    clip.armForDefinition(element, 2000);
    clip.clear(element);
    element.currentTime = 3;
    expect(clip.stopIfReached(element, seek)).toBeNull();
    expect(element.pause).toHaveBeenCalledOnce();
    expect(seek).not.toHaveBeenCalled();
  });

  it.each([
    [1, null],
    [1.3, 1200],
  ])("handles HTML EOF at %s without seeking", (time, result) => {
    const clip = new SubtitlePlaybackBoundary();
    const element = audio({ setPlaybackBoundary: undefined });
    clip.armForDefinition(element, 1200);
    element.ended = true;
    element.currentTime = time;
    expect(clip.finishEnded(element)).toBe(result);
    expect(element.currentTime).toBe(time);
    expect(clip.stopIfReached(element)).toBeNull();
  });

  it.each([true, false])(
    "corrects a late sample only within a seekable range (%s)",
    (canSeek) => {
      const clip = new SubtitlePlaybackBoundary();
      const element = {
        currentTime: 0.4,
        ended: false,
        pause: vi.fn(),
        seekable: {
          length: 2,
          start: (i: number) => (i === 0 ? 0 : canSeek ? 1 : 1.25),
          end: (i: number) => (i === 0 ? 0.9 : 5),
        },
      };
      const seek = vi.fn((ms: number) => {
        element.currentTime = ms / 1000;
      });
      clip.armForDefinition(element, 1200);
      element.currentTime = 1.30041;
      expect(clip.stopIfReached(element, seek)).toBe(1200);
      expect(element.pause).toHaveBeenCalledOnce();
      expect(element.currentTime).toBe(canSeek ? 1.2 : 1.30041);
      expect(seek).toHaveBeenCalledTimes(canSeek ? 1 : 0);
      expect(clip.stopIfReached(element, seek)).toBeNull();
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
