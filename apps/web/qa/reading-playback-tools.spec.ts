import { test, expect } from "@playwright/test";

test(
  "quick sleep timer can be set, " + "changed and cancelled without settings",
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
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeGreaterThanOrEqual(2);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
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
