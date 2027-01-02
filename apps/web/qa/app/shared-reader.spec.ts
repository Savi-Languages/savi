import { expect, test } from "@playwright/test";

// Exercise both real routes. The Studio reference only covers the sample page.
for (const theme of ["light", "dark"] as const) {
  test(`shared reader and queued playback in ${theme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(
      (value) => localStorage.setItem("soak.appearance", value),
      theme,
    );
    for (const route of ["book", "episode"]) {
      if (route === "book") {
        await page.goto("/qa/reading.html");
        await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
      } else {
        await page.goto("/qa/?surface=player&cueGaps");
      }
      const root = page.locator(".reading-reader");
      const tab = (name: string) =>
        root.getByRole("button", { name, exact: true });
      await expect(tab("Read")).toHaveAttribute("aria-pressed", "true");
      await expect(root.locator(".reading-cue").first()).toBeVisible();
      const play = root.locator(".reader-transport .reading-play");
      await expect(play).toBeVisible();
      const slider = root.locator(".reader-timeline input");
      const button = (await play.boundingBox())!;
      const timeline = (await slider.boundingBox())!;
      expect(button.width).toBeGreaterThanOrEqual(44);
      expect(timeline.x).toBeGreaterThanOrEqual(button.x + button.width);
      expect(timeline.width).toBeGreaterThan(80);
      const audio = await page.locator("audio").first().elementHandle();
      await page.screenshot({ path: info.outputPath(route + "-read.png") });
      await tab("Listen").press("Enter");
      await expect(tab("Listen")).toHaveAttribute("aria-pressed", "true");
      await expect(root.locator(".record-play")).toBeVisible();
      await expect(root.locator(".reader-timeline")).toBeInViewport();
      await expect(root.locator(".reading-scroll")).toBeHidden();
      if (route === "episode") {
        const caption = root.locator(".book-listen > .coast-listen-copy");
        const word = caption.getByRole("button", { name: "弁護士" });
        await expect(word).toBeVisible();
        await expect(
          caption.getByRole("button", { name: "Study sentence" }),
        ).toBeInViewport({ ratio: 0.99 });
        await expect(caption).toBeInViewport({ ratio: 0.99 });
        await expect(root.locator(".record-play")).toBeInViewport({
          ratio: 0.99,
        });
      }
      await page.screenshot({ path: info.outputPath(route + "-listen.png") });
      await tab("Read").click();
      await expect(tab("Read")).toHaveAttribute("aria-pressed", "true");
      await expect(play).toBeVisible();
      expect(await audio!.evaluate((node) => node.isConnected)).toBe(true);
      expect(
        await root.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
  });
}
