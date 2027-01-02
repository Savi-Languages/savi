import { expect, test, type Locator } from "@playwright/test";
import { blockExternalRequests } from "./review.testFixtures";

test.beforeEach(blockExternalRequests);

test("Review actions clear the player, with and without an undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/qa/?reviewDock");
  const press = (name: RegExp | string) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const dock = page.getByTestId("now-playing-dock");
  const clearOfPlayer = async (control: Locator) => {
    await expect(control).toBeInViewport({ ratio: 1 });
    const button = await control.boundingBox();
    const player = await dock.boundingBox();
    expect(button!.y + button!.height).toBeLessThanOrEqual(player!.y);
    await control.click({ trial: true });
  };
  await press("Antihero").click();
  await press(/^Review Antihero/)
    .first()
    .click();
  await expect(dock.getByText("海辺の手紙")).toBeVisible();
  const reveal = press("Show answer");
  await clearOfPlayer(reveal);
  await press("I already know this").click();
  await expect(press("Return to learning")).toBeVisible();
  await clearOfPlayer(reveal);
  await reveal.click();
  await clearOfPlayer(press(/^Forgot/));
  await clearOfPlayer(press("I remembered it"));
  await press("Close player").click();
  await expect(dock.getByText("海辺の手紙")).toHaveCount(0);
  await expect(press("I remembered it")).toBeInViewport({ ratio: 1 });
});

const review = "/qa/?surface=menu&coastReview&flashcardLibrary&coastMirror";

for (const theme of ["light", "dark"] as const) {
  test(
    "Coast Review keeps shows, episodes and both cards usable in " + theme,
    async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.addInitScript(
        (value) => localStorage.setItem("soak.appearance", value),
        theme,
      );
      const button = (name: RegExp | string) =>
        page.getByRole("button", { name, exact: typeof name === "string" });
      const details = async (word: string) => {
        const reveal = button("Show answer");
        await expect(reveal).toBeInViewport();
        await reveal.press("Enter");
        const toggle = button("Card details");
        await toggle.press("Enter");
        const sheet = page.getByRole("dialog", { name: "Card details" });
        await expect(
          sheet.getByText(word, { exact: true }).first(),
        ).toBeVisible();
        await expect(
          sheet.getByRole("button", { name: /Ask a follow-up/ }),
        ).toBeInViewport();
        await button("Close Card details").click();
        await expect(sheet).toBeHidden();
        await expect(toggle).toBeFocused();
      };
      await page.goto(review);
      await expect(button("Start review")).toBeEnabled();
      await button("Start review").press("Enter");
      await details("鏡");
      await page.goto(review);
      await button(/^Review by episode/).press("Enter");
      await expect(
        page.getByRole("heading", { name: "Review by show" }),
      ).toBeVisible();
      const show = button("海辺の手紙");
      await show.press("Enter");
      const episode = button(/^Review 海辺の手紙, S01E01/);
      await expect(episode).toContainText("Episode 1");
      const find = page.getByRole("searchbox", { name: "Find an episode" });
      await find.fill("Episode 1");
      await expect(
        page.getByRole("button", { name: /^Review 海辺の手紙,/ }),
      ).toHaveCount(1);
      await expect(episode).toBeVisible();
      await find.fill("");
      await expect(
        page.getByRole("button", { name: /^Review 海辺の手紙,/ }),
      ).toHaveCount(3);
      await episode.press("Enter");
      await expect(
        page.getByRole("heading", { name: "海辺の手紙 · Episode 1" }),
      ).toBeVisible();
      await details("著しい");
      await expect(
        page.getByText(/A noticeable or considerable change/).first(),
      ).toBeVisible();
      await expect(
        page.getByText(/significantly undermining trust/).first(),
      ).toBeVisible();
      await button("Back to episodes").click();
      await button("Back to shows").click();
      await expect(show).toBeFocused();
      await button("Back to Review").click();
      await expect(button("Start review")).toBeVisible();
    },
  );
}

test("a late five-digit count keeps Start review and the covers still", async ({
  page,
}) => {
  await page.goto(review + "&holdOverview");
  await expect(page.getByText("Mixed practice", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const position = () =>
    page
      .locator(".review-banner button, .review-shortlist")
      .evaluateAll((elements) =>
        elements.map((el) => el.getBoundingClientRect().top),
      );
  const before = await position();
  expect(before).toHaveLength(2);
  await page.evaluate(() => document.dispatchEvent(new Event("qa-overview")));
  await expect(page.locator(".review-banner strong")).toHaveText(/12\D?345/);
  const after = await position();
  expect(after).toHaveLength(before.length);
  // A fractional viewport unit can round differently at layout time.
  for (const [index, top] of before.entries()) {
    expect(Math.abs(after[index] - top)).toBeLessThan(0.5);
  }
});
