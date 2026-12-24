import { expect, it } from "vitest";
import { ReadingCheckpoints } from "./readingCheckpoints";

it.each([0.5, 1, 2])("limits continuous playback at %sx", (speed) => {
  const checkpoints = new ReadingCheckpoints(0);
  const writes = [];
  for (let time = 0; time <= 3600000; time += 100) {
    const mode = checkpoints.sample(time * speed, true, time);
    if (mode) writes.push(mode);
  }
  expect(writes.filter((m) => m === "sync")).toHaveLength(120);
  expect(writes.length).toBeGreaterThan(500);
});

it("saves short listens, pauses on a checkpoint and paused seeks", () => {
  const checkpoints = new ReadingCheckpoints(0);
  expect(checkpoints.sample(0, false, 1)).toBeUndefined();
  expect(checkpoints.sample(200, true, 2)).toBeUndefined();
  expect(checkpoints.sample(205, false, 7)).toBe("sync");
  expect(checkpoints.sample(4000, true, 4000)).toBe("checkpoint");
  expect(checkpoints.sample(4000, false, 4001)).toBe("sync");
  expect(checkpoints.sample(4000, false, 4200)).toBeUndefined();
  expect(checkpoints.sample(5000, false, 5000)).toBe("sync");
});
