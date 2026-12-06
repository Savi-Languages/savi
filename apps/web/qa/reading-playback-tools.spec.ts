import { test, expect } from "@playwright/test";

test(
  "quick sleep timer can be set, " + "changed and cancelled without settings",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    const options = page.getByRole("button", {
      name: "Playback options",
      exact: true,
    });
    const timer = async () => {
      await options.click();
      await page.getByRole("button", { name: /^Sleep timer/ }).click();
    };
    await timer();
    await page.getByRole("button", { name: "5 minutes", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(options).toContainText(/4:|5:/);
    await timer();
    await page.getByRole("button", { name: "1 hour", exact: true }).click();
    await expect(options).toContainText(/59:|60:/);
    await timer();
    await page.getByRole("button", { name: "Cancel sleep timer" }).click();
    await expect(options).toHaveText("Playback options");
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
      .getByRole("button", { name: "Playback options", exact: true })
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
    await page.getByLabel("Audio position", { exact: true }).press("Home");
    await page.getByRole("button", { name: "Playback options" }).click();
    await page.getByLabel("Playback speed").selectOption("1.5");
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
