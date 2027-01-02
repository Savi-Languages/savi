import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test(
    "Library covers, episode search and book progress in " + theme,
    async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(
        (value) => localStorage.setItem("soak.appearance", value),
        theme,
      );
      await page.goto(
        "/qa/reading.html?shows&library&coastHome&coastShelf" +
          "&coastEpisodeProgress&coastGallery",
      );
      const shows = page.locator(".gallery .showCard");
      await expect(shows).toHaveCount(6);
      const art = shows.filter({ hasText: "海辺の手紙" });
      await art.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          art
            .locator("img")
            .evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBeGreaterThan(0);
      const fallback = shows.filter({ hasText: "町の声" });
      await fallback.scrollIntoViewIfNeeded();
      await expect(fallback.locator(".home-jacket")).toBeVisible();
      const search = page.getByRole("searchbox", {
        name: "Find a show or episode",
      });
      await search.fill("北へ向かう列車");
      await expect(search).toHaveCSS("outline-style", "solid");
      await expect(search).toHaveCSS("border-top-left-radius", "16px");
      const bar = page.locator(".gallery .shelfFind");
      expect(await search.boundingBox()).toEqual(await bar.boundingBox());
      await expect(shows).toHaveCount(1);
      await expect(art).toBeVisible();
      for (const label of ["Episode 4", "Season 2", "S02E04"]) {
        await search.fill(label);
        await expect(shows).toHaveCount(1);
        await expect(art).toBeVisible();
      }
      await search.fill("風の便り");
      await expect(art).toBeVisible();
      await art.click();

      await expect(page.locator(".coast-episode")).toHaveCount(5);
      const named = page.getByRole("button", { name: /^Open S02E01/ });
      await expect(named).toContainText("風の便り");
      const untitled = page.getByRole("button", { name: /^Open S02E04/ });
      await expect(untitled).toContainText("Episode 4");
      await expect(untitled).toContainText("Season 2");
      await expect(
        page.getByRole("progressbar", {
          name: "Listening progress",
        }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Back to shows" }).click();
      await expect(search).toHaveValue("風の便り");
      await page.getByRole("button", { name: "Clear search" }).click();
      await expect(shows).toHaveCount(6);
      await page
        .getByRole("group", { name: "Library" })
        .getByRole("button", { name: "Books" })
        .click();
      const series = page.locator(".reading-show-toggle");
      await expect(series).toContainText("海辺の手紙");
      await expect(series).toContainText("Passage 2 of 13");
      await expect(series).toHaveAttribute("aria-expanded", "false");
      await series.press("Enter");
      await expect(series).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator(".shelf-parts .reading-book")).toBeVisible();
      await series.click();
      await expect(page.locator(".shelf-parts")).toHaveCount(0);
    },
  );
}
