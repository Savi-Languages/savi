import { expect } from "@playwright/test";

// Native status is asynchronous. Poll the resolved value: waitForFunction with
// an async predicate in our Playwright version accepts the Promise itself and
// can return a false value after just one call, before the decoder is ready.
export async function startNativePlayback(readStatus, play, options = {}) {
  const polling = { timeout: 30000, intervals: [100, 200, 500], ...options };
  await expect
    .poll(async () => (await readStatus()).ready, {
      ...polling,
      message: "Native decoder must be ready before Play",
    })
    .toBe(true);
  await play();
  await expect
    .poll(
      async () => {
        const state = await readStatus();
        return state.playing === true && state.position > 0;
      },
      {
        ...polling,
        message: "Native audio must actually advance before backgrounding",
      },
    )
    .toBe(true);
}
