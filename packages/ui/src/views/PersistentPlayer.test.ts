// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { dismissPlayer, pauseForCompetingReview, relistenClockEnabled } from "./PlayerView";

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
});
