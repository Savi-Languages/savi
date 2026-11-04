import { describe, expect, it } from "vitest";
import {
  AUTO_RECOVER_WINDOW_MS,
  recoveryPositionMs,
  shouldAutoRecover,
} from "./audioRecovery";

describe("shouldAutoRecover", () => {
  it("retries the first failure (src-not-supported / network)", () => {
    expect(shouldAutoRecover(null, 1_000, 4)).toBe(true);
    expect(shouldAutoRecover(null, 1_000, 2)).toBe(true);
    expect(shouldAutoRecover(null, 1_000, undefined)).toBe(true);
  });

  it(
    "does not loop: a second failure inside the window is shown, " +
      "not retried",
    () => {
      expect(
        shouldAutoRecover(1_000, 1_000 + AUTO_RECOVER_WINDOW_MS - 1, 4),
      ).toBe(false);
    },
  );

  it(
    "retries again once the window has passed (a later, " +
      "unrelated failure)",
    () => {
      expect(shouldAutoRecover(1_000, 1_000 + AUTO_RECOVER_WINDOW_MS, 4)).toBe(
        true,
      );
    },
  );

  it("ignores an aborted load — nothing failed", () => {
    expect(shouldAutoRecover(null, 1_000, 1)).toBe(false);
  });
});

describe("recoveryPositionMs", () => {
  it("prefers the element's own position", () => {
    expect(recoveryPositionMs(42_000, 10_000)).toBe(42_000);
  });
  it("falls back to the shown position when the element reports 0", () => {
    expect(recoveryPositionMs(0, 10_000)).toBe(10_000);
  });
  it("is null at the very start (nothing to restore)", () => {
    expect(recoveryPositionMs(0, 0)).toBeNull();
    expect(recoveryPositionMs(Number.NaN, Number.NaN)).toBeNull();
  });
});
