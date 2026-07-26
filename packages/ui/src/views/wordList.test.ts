import { describe, expect, it } from "vitest";
import { dueLabel, relativeDay } from "./WordList";

const DAY = 86_400_000;
const NOW = 1_760_000_000_000;

describe("dueLabel", () => {
  it("distinguishes 'no card' from 'not urgent'", () => {
    // The nullable-urgency contract, at the pixel level: a word the scheduler
    // has no card for must not read as one that is merely far from due.
    expect(dueLabel({ dueAtMs: null }, NOW)).toBe("not in review");
    expect(dueLabel({ dueAtMs: NOW + 90 * DAY }, NOW)).toBe("due in 3mo");
  });

  it("says 'due now' for anything already past", () => {
    expect(dueLabel({ dueAtMs: NOW }, NOW)).toBe("due now");
    expect(dueLabel({ dueAtMs: NOW - DAY }, NOW)).toBe("due now");
    expect(dueLabel({ dueAtMs: NOW - 400 * DAY }, NOW)).toBe("due now");
  });

  it("scales its unit with the horizon", () => {
    expect(dueLabel({ dueAtMs: NOW + 3 * 3_600_000 }, NOW)).toBe("due today");
    expect(dueLabel({ dueAtMs: NOW + DAY }, NOW)).toBe("due tomorrow");
    expect(dueLabel({ dueAtMs: NOW + 5 * DAY }, NOW)).toBe("due in 5d");
    expect(dueLabel({ dueAtMs: NOW + 29 * DAY }, NOW)).toBe("due in 29d");
    expect(dueLabel({ dueAtMs: NOW + 60 * DAY }, NOW)).toBe("due in 2mo");
  });
});

describe("relativeDay", () => {
  it("covers the whole range without a gap", () => {
    expect(relativeDay(0, NOW)).toBe("—");
    expect(relativeDay(NOW, NOW)).toBe("today");
    expect(relativeDay(NOW - DAY, NOW)).toBe("yesterday");
    expect(relativeDay(NOW - 9 * DAY, NOW)).toBe("9d ago");
    expect(relativeDay(NOW - 45 * DAY, NOW)).toBe("2mo ago");
    expect(relativeDay(NOW - 800 * DAY, NOW)).toBe("2y ago");
  });

  it("never reports a future timestamp as ages ago", () => {
    // Clock skew between the device and the cloud is real; a negative delta
    // must degrade to "today", not to a nonsense negative count.
    expect(relativeDay(NOW + 5 * DAY, NOW)).toBe("today");
  });
});
