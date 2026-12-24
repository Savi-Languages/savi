import { describe, expect, it } from "vitest";
import { settledWithin, SPEECH_GRACE_MS } from "./pacing";

describe("settledWithin", () => {
  it(
    "resolves as soon as the promise does, " + "without waiting out the bound",
    async () => {
      const started = Date.now();
      await settledWithin(Promise.resolve(), 10_000);
      expect(Date.now() - started).toBeLessThan(1_000);
    },
  );

  it("resolves on the deadline when nothing ever settles", async () => {
    // The case the bound exists for: a platform that never reports the end of
    // an utterance must not strand the learner in a finished scene.
    await expect(
      settledWithin(new Promise(() => {}), 5),
    ).resolves.toBeUndefined();
  });

  it("treats a rejection as permission to move on", async () => {
    await expect(
      settledWithin(Promise.reject(new Error("no voice")), 10_000),
    ).resolves.toBeUndefined();
  });

  it("waits long enough for a real closing line", () => {
    // 50 words — the brevity ceiling — at a slow 100 wpm is 30s of speech for
    // a whole beat, and a single line is a fraction of that.
    expect(SPEECH_GRACE_MS).toBeGreaterThanOrEqual(10_000);
  });
});
