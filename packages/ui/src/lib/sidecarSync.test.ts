import { describe, expect, it } from "vitest";
import {
  findActiveLineIndex,
  lastLineStartingAtOrBefore,
  nextLineStart,
  prevLineStart,
} from "./sidecarSync";
import type { SidecarLine } from "./types";

function line(index: number, startMs: number, endMs: number): SidecarLine {
  return {
    index,
    text: `line ${index}`,
    startMs,
    endMs,
    sourceStartMs: startMs * 7,
  };
}

// Condensed timeline: two adjacent lines, then a 2000ms gap, then a final line.
// [1000,3000) [3000,5000) ...gap... [7000,9000)
const LINES: SidecarLine[] = [
  line(0, 1000, 3000),
  line(1, 3000, 5000),
  line(2, 7000, 9000),
];

describe("findActiveLineIndex", () => {
  it("returns -1 before the first line", () => {
    expect(findActiveLineIndex(LINES, 0)).toBe(-1);
    expect(findActiveLineIndex(LINES, 999)).toBe(-1);
  });

  it("returns the containing line (startMs inclusive, endMs exclusive)", () => {
    expect(findActiveLineIndex(LINES, 1000)).toBe(0);
    expect(findActiveLineIndex(LINES, 2999)).toBe(0);
    // adjacent boundary goes to the next line
    expect(findActiveLineIndex(LINES, 3000)).toBe(1);
    expect(findActiveLineIndex(LINES, 4500)).toBe(1);
    expect(findActiveLineIndex(LINES, 7000)).toBe(2);
    expect(findActiveLineIndex(LINES, 8999)).toBe(2);
  });

  it("lingers on the previous line for up to 1500ms into a gap", () => {
    expect(findActiveLineIndex(LINES, 5000)).toBe(1); // just past line 1's end
    expect(findActiveLineIndex(LINES, 6500)).toBe(1); // exactly endMs + 1500
    expect(findActiveLineIndex(LINES, 6501)).toBe(-1); // past the linger window
    // still in the gap, no longer lingering
    expect(findActiveLineIndex(LINES, 6999)).toBe(-1);
  });

  it("lingers after the last line, then returns -1", () => {
    expect(findActiveLineIndex(LINES, 9000)).toBe(2);
    expect(findActiveLineIndex(LINES, 10500)).toBe(2);
    expect(findActiveLineIndex(LINES, 10501)).toBe(-1);
  });

  it("honors a custom linger window", () => {
    expect(findActiveLineIndex(LINES, 5400, 200)).toBe(-1);
    expect(findActiveLineIndex(LINES, 5100, 200)).toBe(1);
  });

  it("returns -1 for an empty transcript", () => {
    expect(findActiveLineIndex([], 1234)).toBe(-1);
  });
});

describe("lastLineStartingAtOrBefore", () => {
  it("binary-searches the last line whose startMs <= t", () => {
    expect(lastLineStartingAtOrBefore(LINES, 0)).toBe(-1);
    expect(lastLineStartingAtOrBefore(LINES, 1000)).toBe(0);
    expect(lastLineStartingAtOrBefore(LINES, 2999)).toBe(0);
    expect(lastLineStartingAtOrBefore(LINES, 3000)).toBe(1);
    expect(lastLineStartingAtOrBefore(LINES, 6000)).toBe(1);
    expect(lastLineStartingAtOrBefore(LINES, 99999)).toBe(2);
  });
});

describe("nextLineStart", () => {
  it("returns the start of the first line strictly after t", () => {
    expect(nextLineStart(LINES, 0)).toBe(1000);
    expect(nextLineStart(LINES, 1000)).toBe(3000);
    expect(nextLineStart(LINES, 2500)).toBe(3000);
    expect(nextLineStart(LINES, 5500)).toBe(7000); // from inside the gap
  });

  it("returns null at or after the last line start", () => {
    expect(nextLineStart(LINES, 7000)).toBe(null);
    expect(nextLineStart(LINES, 9999)).toBe(null);
    expect(nextLineStart([], 0)).toBe(null);
  });
});

describe("prevLineStart", () => {
  it("restarts the current line when well into it", () => {
    expect(prevLineStart(LINES, 2500)).toBe(1000);
    expect(prevLineStart(LINES, 4500)).toBe(3000);
  });

  it(
    "jumps to the previous line when within the grace window of the current " +
      "start",
    () => {
      // 300ms into line 1 -> line 0
      expect(prevLineStart(LINES, 3300)).toBe(1000);
      // 100ms into line 2 -> line 1
      expect(prevLineStart(LINES, 7100)).toBe(3000);
    },
  );

  it("clamps to the first line instead of going negative", () => {
    // within grace but no earlier line
    expect(prevLineStart(LINES, 1400)).toBe(1000);
  });

  it("returns null before any line; honors custom grace", () => {
    expect(prevLineStart(LINES, 500)).toBe(null);
    expect(prevLineStart([], 500)).toBe(null);
    // tighter grace -> restart instead
    expect(prevLineStart(LINES, 3300, 100)).toBe(3000);
  });

  it("targets the lingering line from inside a gap", () => {
    // gap after line 1 -> restart line 1
    expect(prevLineStart(LINES, 6000)).toBe(3000);
  });
});
