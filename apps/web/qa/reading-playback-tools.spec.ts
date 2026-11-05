import { test, expect } from "@playwright/test";
import { readingWavFixture } from "./reading-audio-fixture";
import { writeFile } from "node:fs/promises";

test.afterEach(async ({ page }, info) => {
  const state = await page
    .evaluate(() => ({
      media: Array.from(document.querySelectorAll("audio")).map((a) => ({
        currentTime: a.currentTime,
        duration: a.duration,
        ended: a.ended,
        paused: a.paused,
        seeking: a.seeking,
        readyState: a.readyState,
        networkState: a.networkState,
        error: a.error && { code: a.error.code, message: a.error.message },
      })),
      events: (window as any).__qaMediaEvents ?? [],
    }))
    .catch(() => ({}));
  await writeFile(info.outputPath("media-state.json"), JSON.stringify(state));
  await info.attach("media-state", {
    path: info.outputPath("media-state.json"),
    contentType: "application/json",
  });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const events: unknown[] = [];
    (window as any).__qaMediaEvents = events;
    for (const name of [
      "loadedmetadata",
      "seeking",
      "seeked",
      "ended",
      "play",
      "playing",
      "pause",
      "error",
    ])
      document.addEventListener(
        name,
        (event) => {
          const a = event.target;
          if (a instanceof HTMLMediaElement)
            events.push({
              event: name,
              time: a.currentTime,
              ended: a.ended,
              seeking: a.seeking,
              ready: a.readyState,
              error: a.error?.code ?? null,
            });
        },
        true,
      );
    const original = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      events.push({ event: "revoke", url });
      original(url);
    };
  });
});

// Control experiment: the same bytes and EOF seek without Savi's player.
// Keep assertions about Savi in the regression below; attach the control state
// so a browser-resource failure is distinguishable from application ordering.
test("rewind from EOF retains the final position before resuming", async ({
  page,
  browserName,
}, info) => {
  const linuxWebKit = process.platform === "linux" && browserName === "webkit";
  const bytes = Buffer.from(await readingWavFixture().arrayBuffer()).toString(
    "base64",
  );
  await page.goto("/qa/reading.html");
  await page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const a = document.createElement("audio");
    a.controls = true;
    a.preload = "metadata";
    a.src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    document.body.append(a);
  }, bytes);
  const audio = page.locator("audio");
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState))
    .toBeGreaterThanOrEqual(1);
  await audio.evaluate((a: HTMLAudioElement) => {
    a.currentTime = a.duration;
  });
  await page.waitForFunction(() => {
    const a = document.querySelector("audio")!;
    return a.error || !a.seeking;
  });
  const result = await audio.evaluate((a: HTMLAudioElement) => ({
    time: a.currentTime,
    ended: a.ended,
    seeking: a.seeking,
    error: a.error && { code: a.error.code, message: a.error.message },
  }));
  await writeFile(info.outputPath("bare-eof.json"), JSON.stringify(result));
  await info.attach("bare-eof", {
    path: info.outputPath("bare-eof.json"),
    contentType: "application/json",
  });
  if (linuxWebKit) {
    // Apply the exemption only after reproducing the exact independent error.
    // Setup failures, a different error, or an engine fix must still fail CI.
    expect(
      result.error,
      "EOF control changed; revisit and remove issue #91's exemption",
    ).toEqual({
      code: 2,
      message: "Media failed to load: R2: ",
    });
    test.fail(
      true,
      "Confirmed bare-media failure: " +
        "https://github.com/Savi-Languages/savi/issues/91",
    );
  }
  expect(result.error).toBeNull();
  await audio.evaluate((a) => a.remove());
  await clearSeekEvents(page);
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState))
    .toBeGreaterThanOrEqual(2);
  await page
    .getByLabel("Audio position", { exact: true })
    .evaluate((el: HTMLInputElement) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(el, "12000");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await expectSeek(page, 12);
  await clearSeekEvents(page);
  await page
    .getByRole("button", { name: "Replay options", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Back 10 seconds", exact: true })
    .click();
  await expectSeek(page, 2);
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThan(2);
  expect(await audio.evaluate((a: HTMLAudioElement) => a.error)).toBeNull();
});

async function clearSeekEvents(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    (window as any).__qaMediaEvents.length = 0;
  });
}
async function expectSeek(
  page: import("@playwright/test").Page,
  target: number,
) {
  await expect
    .poll(() =>
      page.evaluate(
        (t) =>
          (window as any).__qaMediaEvents.some(
            (e: any) =>
              e.event === "seeked" && e.time >= t - 0.1 && e.time <= t + 0.2,
          ),
        target,
      ),
    )
    .toBe(true);
  expect(
    await page.locator("audio").evaluate((a: HTMLAudioElement) => a.error),
  ).toBeNull();
}

test(
  "quick sleep timer can be set, " +
    "changed and cancelled without " +
    "settings",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Sleep timer", exact: true })
      .click();
    await page.getByRole("button", { name: "5 minutes", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Sleep timer, .* remaining/ }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Sleep timer, .* remaining/ })
      .click();
    await expect(
      page.getByRole("button", { name: "Close Sleep timer", exact: true }),
    ).toBeFocused();
    await page.getByRole("button", { name: "1 hour", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /Sleep timer, (59:|60:)/ }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Sleep timer, .* remaining/ })
      .click();
    await page
      .getByRole("button", { name: "Cancel sleep timer", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Sleep timer", exact: true }),
    ).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  },
);

test(
  "replay controls stay collapsed, rewind starts audio and half-speed " +
    "restores the chosen speed",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await expect(
      page.getByRole("button", {
        name: "Replay previous sentence",
        exact: true,
      }),
    ).toHaveCount(0);
    // This case exercises rewind from a loaded position, not initial loading.
    // WebKit can expose the slider before the blob's metadata is available.
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.readyState),
      )
      .toBeGreaterThanOrEqual(2);
    await page
      .getByLabel("Audio position", { exact: true })
      .evaluate((el: HTMLInputElement) => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        setter.call(el, "11000");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await expectSeek(page, 11);
    await clearSeekEvents(page);
    await page
      .getByRole("button", { name: "Replay options", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Back 10 seconds", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expectSeek(page, 1);
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeGreaterThan(1);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await clearSeekEvents(page);
    await page
      .getByLabel("Audio position", { exact: true })
      .evaluate((el: HTMLInputElement) => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        setter.call(el, "5000");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await expectSeek(page, 5);
    await clearSeekEvents(page);
    await page
      .getByRole("button", { name: "Replay options", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Replay previous sentence", exact: true })
      .click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeLessThan(1);
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByLabel("Audio position", { exact: true }).press("Home");
    await page
      .getByLabel("Playback speed", { exact: true })
      .selectOption("1.5");
    await page
      .getByRole("button", { name: "Replay options", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "Replay sentence at half speed",
        exact: true,
      })
      .click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.playbackRate),
      )
      .toBe(0.75);
    await expect
      .poll(
        () => page.locator("audio").evaluate((a: HTMLAudioElement) => a.paused),
        { timeout: 10000 },
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.playbackRate),
      )
      .toBe(1.5);
  },
);
