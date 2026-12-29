import {
  blockExternalRequests,
  activate,
  savedPosition,
} from "./review.testFixtures";
import { test, expect } from "@playwright/test";

test.beforeEach(blockExternalRequests);

test(
  "current audio survives a fresh app " + "load and stays on the home surface",
  async ({ page }) => {
    await page.goto("/qa/?surface=current-audio&seed=1");
    await expect(page.getByLabel("Open the player")).toContainText(
      "The episode that stays",
    );
    await expect(page.getByLabel("Open the player")).toContainText(
      "0:13 / 0:30",
    );
    expect(await savedPosition(page, "sample-current")).toBe(12500);
    expect(
      await savedPosition(page, "sample-current", "startup-token-race"),
    ).toBeNull();

    // A second navigation creates a fresh JS process while preserving the
    // browser/app local storage, matching tomorrow's app relaunch.
    await page.goto("/qa/?surface=current-audio");
    expect(await savedPosition(page, "sample-current")).toBe(12500);
    const current = page.getByLabel("Open the player");
    await expect(current).toContainText("The episode that stays");
    await expect(current).toContainText("0:13 / 0:30");
    await expect(
      page.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();

    // Prove that the media clock resumes from the stored checkpoint.
    const resumed = page.locator("audio");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(
        () => resumed.evaluate((a) => (a as HTMLAudioElement).currentTime),
        { timeout: 5000 },
      )
      .toBeGreaterThan(12.6);
    await page.getByRole("button", { name: "Pause", exact: true }).click();

    // Start the independent engagement and tracking checks from zero.
    await page.goto("/qa/?surface=current-audio&seed=tracking");
    await expect(current).toContainText("The episode that stays");
    await expect(current).toContainText("0:00 / 0:30");

    const dock = page.getByTestId("now-playing-dock");
    await expect(dock).toBeVisible();
    const layout = await page.locator("main").evaluate(
      (main, dockElement) => {
        const mainBox = main.getBoundingClientRect();
        const dockBox = (dockElement as HTMLElement).getBoundingClientRect();
        return {
          dockPosition: getComputedStyle(dockElement as HTMLElement).position,
          mainBottom: mainBox.bottom,
          dockTop: dockBox.top,
        };
      },
      await dock.elementHandle(),
    );
    expect(layout.dockPosition).not.toBe("fixed");
    expect(layout.mainBottom).toBeLessThanOrEqual(layout.dockTop + 1);

    const audio = page.locator("audio");
    await audio.evaluate((node) =>
      node.setAttribute("data-qa-instance", "persistent"),
    );
    await page.getByRole("button", { name: "Stats", exact: true }).click();
    await expect(dock).toBeVisible();
    await expect(audio).toHaveCount(1);
    await expect(audio).toHaveAttribute("data-qa-instance", "persistent");

    // Navigation minimizes this same PlayerView instead of unmounting it. Its
    // playback tracker and engagement clock must therefore keep owning the
    // audio, not merely leave an untracked native/browser element making noise.
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  __saviQaActivity?: {
                    heard: Array<{ episodeId: string; mediaTimeMs: number }>;
                  };
                }
              ).__saviQaActivity?.heard.filter(
                (row) =>
                  row.episodeId === "sample-current" &&
                  row.mediaTimeMs >= 0 &&
                  row.mediaTimeMs < 6000,
              ).length ?? 0,
          ),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    // Wait for actual playback, including on a slow or buffering device.
    // A connected device should flush without another online event.
    await expect
      .poll(
        () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
        { timeout: 15000 },
      )
      .toBeGreaterThan(6);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  __saviQaActivity?: {
                    sessions: Array<{
                      kind?: string;
                      source?: string;
                      engagedMs?: number;
                    }>;
                  };
                }
              ).__saviQaActivity?.sessions.length ?? 0,
          ),
        { timeout: 3000 },
      )
      .toBeGreaterThan(0);
    const activity = await page.evaluate(
      () =>
        (
          window as Window & {
            __saviQaActivity?: {
              sessions: Array<{
                kind?: string;
                source?: string;
                engagedMs?: number;
              }>;
            };
          }
        ).__saviQaActivity?.sessions ?? [],
    );
    expect(activity).toContainEqual(
      expect.objectContaining({
        kind: "relisten",
        source: "relisten:sample-current",
        engagedMs: expect.any(Number),
      }),
    );
    const relisten = activity.find(
      (session) => session.source === "relisten:sample-current",
    );
    expect(relisten?.engagedMs).toBeGreaterThanOrEqual(5000);

    // With no second library item, completion loops the same recording rather
    // than leaving the player stopped at its end.
    await audio.evaluate((node) =>
      (node as HTMLAudioElement).dispatchEvent(new Event("ended")),
    );
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(2);

    await page.getByRole("button", { name: "Close the player" }).click();
    await page.goto("/qa/?surface=current-audio");
    await expect(page.getByLabel("Open the player")).toHaveCount(0);
  },
);

test(
  "a show finale keeps playing into " + "the next show and wraps the library",
  async ({ page }) => {
    await page.goto("/qa/?surface=continuous-audio&seed=1");
    const dock = page.getByLabel("Open the player");
    await expect(dock).toContainText("S01E02 Finale");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    async function finishCurrentEpisode() {
      const audio = page.locator("audio");
      await expect(audio).toHaveCount(1);
      await expect
        .poll(() =>
          audio.evaluate((node) => (node as HTMLAudioElement).duration),
        )
        .toBeGreaterThan(1);
      await audio.evaluate((node) => {
        const player = node as HTMLAudioElement;
        player.currentTime = player.duration;
        // Chromium's mobile emulation can asynchronously undo a near-end seek
        // while media is playing. Dispatch the browser's real completion event
        // after moving the clock to the end; WebKit also covers natural EOF.
        player.dispatchEvent(new Event("ended"));
      });
    }

    await finishCurrentEpisode();
    await expect(dock).toContainText("S01E01 Next show", { timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();

    await finishCurrentEpisode();
    await expect(dock).toContainText("S01E01 First", { timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
  },
);

test("the app shell responds to changes in the top safe area", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Inset override requires CDP");
  await page.goto("/qa/");
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  const top = async () => (await main.boundingBox())?.y;
  expect(await top()).toBe(0);
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const inset of [36, 0]) {
      await cdp.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: inset },
      });
      await expect.poll(top).toBe(inset);
    }
  } finally {
    await cdp.detach();
  }
});

test("the mini player leaves the Takes rebuild button clear", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=takes");
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  await activate(button("Player settings"), info);
  await activate(button("Choose capture"), info);
  await activate(page.getByRole("checkbox").first(), info);
  const rebuild = button("Rebuild episode");
  const reopen = button("Open the player");
  await expect(rebuild).toBeEnabled();
  await expect(reopen).toBeInViewport();
  // On short landscape screens the capture list scrolls inside its pane.
  await rebuild.scrollIntoViewIfNeeded();
  await expect(rebuild).toBeInViewport({ ratio: 1 });
  const action = await rebuild.boundingBox();
  const player = await reopen.boundingBox();
  if (!action || !player) throw Error("Missing Takes controls");
  expect(action.y + action.height).toBeLessThanOrEqual(player.y);
  const audio = page.locator("audio:not(.take-audio)");
  await audio.evaluate((node) => node.setAttribute("data-before-rebuild", "1"));
  await activate(rebuild, info);
  const confirmation = page.getByRole("dialog", { name: "Rebuild episode" });
  await expect(confirmation).toBeVisible();
  await expect(audio).toHaveAttribute("data-before-rebuild", "1");
  await activate(
    confirmation.getByRole("button", { name: "Rebuild", exact: true }),
    info,
  );
  await expect(
    page.getByText("Rebuilt with 2 lines.", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-before-rebuild]")).toHaveCount(0);
  await activate(reopen, info);
  await expect(button("Player settings")).toBeVisible();
});
