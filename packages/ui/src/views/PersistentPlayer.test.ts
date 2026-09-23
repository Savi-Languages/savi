// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { dismissPlayer, relistenClockEnabled } from "./PlayerView";

describe("persistent player coordination", () => {
  it("yields foreground engagement while minimized but counts hidden playback", () => {
    expect(relistenClockEnabled(true, "visible")).toBe(false);
    expect(relistenClockEnabled(true, "hidden")).toBe(true);
    expect(relistenClockEnabled(false, "visible")).toBe(true);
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
