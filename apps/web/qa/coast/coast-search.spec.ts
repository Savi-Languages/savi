import { expect, test } from "@playwright/test";

for (const appearance of ["light", "dark"]) {
  test(
    "Search opens the second identical cue and restores results in " +
      appearance,
    async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await page.addInitScript(
        (theme) => localStorage.setItem("soak.appearance", theme),
        appearance,
      );
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route(/^https?:/, (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1"
          ? route.continue()
          : route.abort(),
      );
      await page.goto(
        "/qa/reading.html?shows&library&repeatCue&regionalHints",
        {
          waitUntil: "commit",
        },
      );
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("button", { name: "Home" })
        .click();
      await page.getByRole("button", { name: "Search", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Search", exact: true });
      const field = dialog.getByRole("searchbox");
      await field.fill("同じ言葉");
      const lines = dialog.getByRole("button", { name: "Lines", exact: true });
      await lines.click();
      const matches = dialog.getByRole("button", { name: /同じ言葉/ });
      await expect(matches).toHaveCount(6, { timeout: 20000 });
      const second = dialog.getByRole("button", {
        name: /同じ言葉.*S01E02.*0:04/,
      });
      await expect(second).toBeVisible();
      await page.context().setOffline(true);
      await field.fill("attic");
      await expect(
        dialog.getByText("No matches.", { exact: true }),
      ).toBeVisible();
      await expect(matches).toHaveCount(0);
      await field.fill("expression");
      await expect(second).toContainText("言葉 · expression");
      await expect(second).toContainText("Dictionary hint");
      await second.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("hints.png") });
      await field.fill("同じ言葉");
      await expect(second).not.toContainText("Dictionary hint");
      await page.context().setOffline(false);
      await expect(dialog).toBeInViewport();
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("results.png") });
      await second.focus();
      const body = dialog.locator(".reading-dialog-body");
      const top = await body.evaluate((el) => el.scrollTop);
      await page.keyboard.press("Enter");
      await expect(page.locator(".reading-reader")).toHaveAttribute(
        "data-mode",
        "listen",
        { timeout: 20000 },
      );
      await expect(page.locator(".reader-timeline input")).toHaveValue("4000");
      await expect(page.locator(".coast-listen-copy")).toContainText(
        "同じ言葉",
      );
      // The displayed slider can move even if the decoder starts at zero.
      // Read the start from the media element before the next round trip.
      const audio = page.locator("audio");
      await audio.evaluate((a: HTMLAudioElement) => {
        a.addEventListener(
          "play",
          () => {
            a.dataset.cueStart = String(a.currentTime);
          },
          { once: true },
        );
      });
      await page.getByRole("button", { name: "Play", exact: true }).click();
      await expect(audio).toHaveAttribute("data-cue-start", /\d/, {
        timeout: 20000,
      });
      expect(Number(await audio.getAttribute("data-cue-start"))).toBeCloseTo(
        4,
        1,
      );
      await expect
        .poll(
          () => audio.evaluate((a: HTMLAudioElement) => a.currentTime),
          { timeout: 20000 },
        )
        .toBeGreaterThan(4.05);
      expect(await audio.evaluate((a: HTMLAudioElement) => a.error)).toBeNull();
      await audio.evaluate((a: HTMLAudioElement) => a.pause());
      expect(page.url()).not.toContain(encodeURIComponent("同じ言葉"));
      await page.locator(".reading-reader-head > button").first().click();
      await expect(field).toHaveValue("同じ言葉");
      await expect(lines).toHaveAttribute("aria-pressed", "true");
      await expect(matches).toHaveCount(6);
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(top);
      await dialog
        .getByRole("button", { name: /同じ言葉.*S01E02.*0:00/ })
        .click();
      await expect(
        page.locator(".reading-reader:visible .reader-timeline input"),
      ).toHaveValue("0");
      await page.goBack();
      await expect(field).toHaveValue("同じ言葉");
    },
  );
}
