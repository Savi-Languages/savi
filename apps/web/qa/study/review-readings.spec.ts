import { expect, test } from "@playwright/test";

for (const mode of ["mixed", "episode"]) {
  test(
    mode + " keeps the reading on the chosen 明日",
    async ({ page }, info) => {
      const mixed = mode === "mixed";
      await page.addInitScript((dark) => {
        localStorage.setItem("soak.appearance", dark ? "dark" : "light");
      }, info.project.name === "desktop");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route(/^https?:/, (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1"
          ? route.continue()
          : route.abort(),
      );
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const url = "/qa/?singleCard&readingChanges";
      await page.goto(
        mixed ? url + "&surface=menu&largeShelf&flashcardLibrary" : url,
      );
      if (mixed) {
        await button("Review options").click();
        await page.getByRole("radio", { name: "Production" }).click();
        await page.keyboard.press("Escape");
        await button("Start review").click();
      } else {
        await button("Antihero").click();
        await page.getByRole("button", { name: /Review Antihero/ }).click();
      }
      const show = button("Show answer");
      await expect(show).toBeVisible();
      await expect(button("Look up 明日")).toHaveCount(0);
      await expect(page.getByText("あした", { exact: true })).toHaveCount(0);
      if (mixed)
        await expect(page.getByText("明日", { exact: true })).toHaveCount(0);
      await show.click();
      const help = page.getByLabel("Word definition", { exact: true });
      await button("Look up 夕暮れ").click();
      await expect(help).toContainText(/ぐれ.*くれ/);
      await button("Look up 切符").click();
      await expect(help).toContainText("silent beat");
      await expect(help.getByText("きっぷ", { exact: true })).toBeVisible();
      const tomorrow = button("Look up 明日");
      await expect(tomorrow).toHaveCount(2);
      await tomorrow.first().click();
      await expect(help).toContainText(/whole word.*bright.*day/);
      const alternate = help.locator(".reading-dict-reading");
      await expect(alternate).toHaveText("Other reading あす");
      await help.scrollIntoViewIfNeeded();
      expect(
        await help.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await page.screenshot({ path: info.outputPath(mode + "-reading.png") });
      await tomorrow.last().focus();
      await tomorrow.last().press("Enter");
      await expect(tomorrow.last()).toHaveAttribute("aria-expanded", "true");
      await expect(help.getByText("あす", { exact: true })).toBeVisible();
      await expect(alternate).toHaveText("Other reading あした");
      await expect(help).not.toContainText("whole word");
      // Scrolling can put the first word under a stationary pointer.
      await tomorrow.first().dispatchEvent("mouseover");
      await expect(tomorrow.last()).toHaveAttribute("aria-expanded", "true");
      await button("Card details").click();
      const details = page.getByRole("dialog", { name: "Card details" });
      await expect(details).toBeVisible();
      await expect(details).not.toContainText("First occurrence pitch");
      await expect(details).not.toContainText("あした");
      const selected = details.locator(
        mixed ? ".review-context-surface" : "mark",
      );
      await expect(selected).toHaveText("明日");
      expect(
        await selected.evaluate((el) => el.previousSibling?.textContent),
      ).toBe("🌅夕暮れに切符を買う。明日も");
      await button("Close Card details").click();
      await expect(show).toHaveCount(0);
      await expect(button("Card details")).toBeVisible();
      await expect(page.locator("body")).not.toHaveAttribute(
        "data-grade-count",
        "1",
      );
    },
  );
}
