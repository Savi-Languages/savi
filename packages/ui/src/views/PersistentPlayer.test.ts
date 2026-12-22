// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  dismissPlayer,
  pauseForCompetingReview,
  previewStartPositionMs,
  relistenClockEnabled,
} from "./PlayerView";

describe("persistent player coordination", () => {
  it("yields foreground engagement only to visible Review", () => {
    expect(relistenClockEnabled(false, "visible")).toBe(true);
    expect(relistenClockEnabled(true, "visible")).toBe(false);
    expect(relistenClockEnabled(true, "hidden")).toBe(true);
  });

  it("pauses the persistent owner when Review takes audio focus", () => {
    const playing = { paused: false, pause: vi.fn() };
    const paused = { paused: true, pause: vi.fn() };

    expect(pauseForCompetingReview(playing, true)).toBe(true);
    expect(playing.pause).toHaveBeenCalledOnce();
    expect(pauseForCompetingReview(paused, true)).toBe(false);
    expect(paused.pause).not.toHaveBeenCalled();
    expect(pauseForCompetingReview(playing, false)).toBe(false);
  });

  it("saves the exact position before pausing and dismissing", () => {
    const order: string[] = [];
    const audio = {
      readyState: 1,
      currentTime: 42.25,
      ended: false,
      pause: vi.fn(() => order.push("pause")),
    };
    const save = vi.fn((_id: string, _ms: number) => order.push("save"));
    const dismiss = vi.fn(() => order.push("dismiss"));

    dismissPlayer(audio, "Show/Ep", save, dismiss);

    expect(save).toHaveBeenCalledWith("Show/Ep", 42_250);
    expect(order).toEqual(["save", "pause", "dismiss"]);
  });

  it("starts an untouched preview at the saved resume position", () => {
    expect(previewStartPositionMs(42_250, 600_000)).toBe(42_250);
    expect(previewStartPositionMs(599_000, 600_000)).toBe(0);
  });
});

it("preserves saved progress when dismissed before metadata", () => {
  let saved = 42000;
  const audio = {
    currentTime: 0,
    readyState: 0,
    ended: false,
    pause: vi.fn(),
  };
  const dismiss = vi.fn();
  dismissPlayer(audio, "a", (_, ms) => (saved = ms), dismiss);
  expect(saved).toBe(42000);
  expect(dismiss).toHaveBeenCalledOnce();
});
