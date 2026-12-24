import { test } from "node:test";
import assert from "node:assert/strict";
import { startNativePlayback } from "./native-playback-wait.mjs";

const fast = { timeout: 500, intervals: [1] };
test(
  "waits through false readiness and zero-position samples before " +
    "succeeding",
  async () => {
    const states = [
      { ready: false },
      { ready: false },
      { ready: true },
      { ready: true, playing: false, position: 0 },
      { ready: true, playing: true, position: 0 },
      { ready: true, playing: true, position: 0.1 },
    ];
    let reads = 0,
      plays = 0;
    await startNativePlayback(
      async () => states[reads++],
      async () => {
        assert.equal(
          reads,
          3,
          "Play must not be sent while the decoder is loading",
        );
        plays++;
      },
      fast,
    );
    assert.equal(reads, 6);
    assert.equal(plays, 1);
  },
);
test("a decoder that never becomes ready cannot start playback", async () => {
  let plays = 0;
  await assert.rejects(
    startNativePlayback(
      async () => ({ ready: false }),
      async () => plays++,
      {
        timeout: 60,
        intervals: [1],
      },
    ),
    /Native decoder must be ready/,
  );
  assert.equal(plays, 0);
});
test(
  "Play resolving without actual audio " + "progress cannot satisfy acceptance",
  async () => {
    await assert.rejects(
      startNativePlayback(
        async () => ({ ready: true, playing: true, position: 0 }),
        async () => {},
        {
          timeout: 60,
          intervals: [1],
        },
      ),
      /Native audio must actually advance/,
    );
  },
);
