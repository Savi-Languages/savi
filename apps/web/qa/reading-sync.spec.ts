import { test, expect } from "@playwright/test";
import { rainLookup } from "./readingLookups";

test(
  "an unavailable library is not presented as empty and retry restores " +
    "its books",
  async ({ page }) => {
    await page.routeWebSocket(
      (url) => url.hostname === "127.0.0.1",
      (ws) => ws.close(),
    );
    await page.goto("/qa/reading.html?failReading=once");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "A place for your next good read" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Add your first book" }),
    ).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText(
      "Reading sync isn’t available yet",
    );
    await expect(
      page.getByRole("button", { name: "Sync now", exact: true }),
    ).toHaveCount(0);
    await page.screenshot({
      path:
        `../../.test-runtime/reading/visual/` +
        `${test.info().project.name}/library-unavailable.png`,
    });
    // This book exists only in the simulated remote library.
    const book = page.getByRole("button", { name: /雨上がりの散歩/ });
    await expect(book).toHaveCount(0);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(book).toBeVisible();
    // Online success clears transient loading and offline indicators.
    await expect(page.getByRole("status")).toHaveCount(0);
    await book.click();
    await expect(
      page.getByRole("button", rainLookup),
    ).toBeVisible();
    // Successful background sync stays quiet while reading.
    await expect(page.getByText("Library synced", { exact: true })).toHaveCount(
      0,
    );
  },
);
