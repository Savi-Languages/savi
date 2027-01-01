import { expect, it } from "vitest";
import {
  EngagementClock,
  type SessionFlush,
} from "@savi/shared/engagement-clock";
import { foldToLocalDays } from "./localDays";

const midnight = Date.UTC(2026, 10, 1, 4);
function play(minutes: number) {
  const sessions: SessionFlush[] = [];
  const clock = new EngagementClock({
    foregroundKind: "watch",
    backgroundKind: "listen",
    onFlush: (block) => sessions.push(block),
  });
  for (let t = 0; t <= minutes * 60000; t += 1000)
    clock.tick(t, midnight - 60000 + t, {
      playing: true,
      focused: true,
      visible: true,
      lastInteractionAt: 0,
    });
  clock.flush();
  // The cloud credits immutable blocks to their starting UTC bucket.
  return foldToLocalDays(
    sessions.map(({ startedAtMs, kind, engagedMs }) => ({
      bucketStartMs: Math.floor(startedAtMs / 900000) * 900000,
      kind,
      engagedMs,
    })),
    {
      timeZone: "America/New_York",
      fillFrom: midnight - 86400000,
      fillTo: midnight + 25 * 3600000,
    },
  );
}

it("credits a 23:59–00:01 session once, on its starting day", () => {
  expect(play(2).map((d) => [d.day, d.totalMs])).toEqual([
    ["2026-10-31", 120000],
    ["2026-11-01", 0],
  ]);
});
it("credits the next block on the 25-hour day after a rollover", () => {
  expect(play(6).map((d) => d.totalMs)).toEqual([300000, 60000]);
});
