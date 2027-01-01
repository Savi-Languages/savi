import { expect, it } from "vitest";
import { formatDuration, minuteAmount } from "./kindPalette";

it.each([
  [0, "—", "0"],
  [1, "<1s", "<1"],
  [1200, "1s", "<1"],
  [30_000, "30s", "<1"],
  [59_499, "59s", "<1"],
  [59_500, "<1m", "<1"],
  [59_999, "<1m", "<1"],
  [60_000, "1m", "1"],
  [90_000, "2m", "2"],
  [3_600_000, "1h", "60"],
] as const)(
  "keeps time and calendar units consistent at %i ms",
  (ms, precise, inMinutes) => {
    expect(minuteAmount(ms / 60000)).toBe(inMinutes);
    expect(formatDuration(ms)).toBe(precise);
  },
);
