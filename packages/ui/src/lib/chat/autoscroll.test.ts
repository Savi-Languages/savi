import { describe, expect, it } from "vitest";
import { isNearBottom, STICK_THRESHOLD_PX } from "./autoscroll";

/** A container 400px tall holding `content`, scrolled to `top`. */
const box = (top: number, content = 2000) => ({
  scrollTop: top,
  scrollHeight: content,
  clientHeight: 400,
});

describe("isNearBottom", () => {
  it("is true at the bottom and false when the reader has scrolled up", () => {
    expect(isNearBottom(box(1600))).toBe(true);
    expect(isNearBottom(box(200))).toBe(false);
  });

  it("tolerates the last few pixels", () => {
    // Fractional device pixels and rounding leave a reader who is visibly at
    // the bottom slightly short of it; a strict test would stop following.
    expect(isNearBottom(box(1600 - STICK_THRESHOLD_PX + 1))).toBe(true);
    expect(isNearBottom(box(1600 - STICK_THRESHOLD_PX - 1))).toBe(false);
  });

  it("treats a container shorter than its viewport as at the bottom", () => {
    // Nothing to scroll: there is no "scrolled up" state to protect, and
    // saying otherwise would stop the first few beats from following.
    expect(
      isNearBottom({ scrollTop: 0, scrollHeight: 120, clientHeight: 400 }),
    ).toBe(true);
  });
});
