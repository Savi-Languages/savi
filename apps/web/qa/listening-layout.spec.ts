import { expect, test } from "@playwright/test";

test("long episode titles stay inside their tap targets", async ({ page }) => {
  await page.goto("/qa/?surface=episodes&flashcardLibrary");
  const card = page.locator(".episode-card").filter({ hasText: "very long" });
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "../../.test-runtime/listening-list.png" });
  const out = await card.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const title = el.querySelector(".episode-title")!.getBoundingClientRect();
    const meta = el.querySelector(".episode-meta")!.getBoundingClientRect();
    return Math.max(
      box.top - title.top,
      meta.bottom - box.bottom,
      meta.right - box.right,
      el.scrollWidth - el.clientWidth,
    );
  });
  expect(out).toBeLessThanOrEqual(1);
});

test("transport fits a narrow phone", async ({ page }) => {
  await page.goto("/qa/?surface=player&cueGaps");
  const transport = page.locator(".buttons-row");
  await expect(transport).toBeVisible();
  for (const width of [360, 320, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await page.screenshot({ path: `../../.test-runtime/player-${width}.png` });
    const result = await transport.evaluate((el) => {
      const play = el.querySelector(".play-btn")!.getBoundingClientRect();
      return Math.max(
        el.scrollWidth - el.clientWidth,
        Math.abs(play.width - play.height),
        play.bottom - window.innerHeight,
      );
    });
    expect.soft(result).toBeLessThanOrEqual(1);
  }
});
