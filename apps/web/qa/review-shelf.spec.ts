import { expect, test, type Page } from "@playwright/test";

async function useManualPaging(page: Page) {
  // Exercise the same Load more control used on WebViews without observers.
  await page.addInitScript(() => {
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: undefined,
    });
  });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const requests: string[] = [];
    Object.assign(window, { reviewRequests: requests });
    window.addEventListener("qa:review-request", (event) => {
      requests.push((event as CustomEvent<string>).detail);
    });
  });
});

test(
  "pages a large shelf and opens only " + "the selected episode's current set",
  async ({ page }, info) => {
    await useManualPaging(page);
    await page.goto("/qa/?largeShelf");
    const shelf = page.getByRole("region", { name: "Episodes", exact: true });
    const rows = shelf.getByRole("button", { name: /^Review / });
    await expect(rows).toHaveCount(0);
    await expect(shelf.locator("button[data-show]")).toHaveCount(12);
    const shows = shelf.locator("button[data-show]");
    const names = () =>
      shows.evaluateAll((elements) =>
        elements.map((el) => el.getAttribute("data-show")!),
      );
    const first = await names();
    const more = shelf.getByRole("button", { name: "Load more", exact: true });
    await more.focus();
    await more.press("Enter");
    await expect(shows).toHaveCount(20);
    const next = await names();
    expect(next.slice(0, first.length)).toEqual(first);
    expect(new Set(next).size).toBe(next.length);
    const search = page.getByRole("searchbox", {
      name: "Find a show or episode",
    });
    await search.fill("missing");
    await expect(shelf.getByText("No matching episodes.")).toBeVisible();
    await search.fill("Antihero");
    await expect(shows).toHaveCount(1);
    await shows.click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAccessibleName(
      "Review Antihero, S01E02, 56 items ready",
    );
    await page.getByText("Review preferences", { exact: true }).click();
    await page.getByRole("button", { name: "24", exact: true }).click();
    await page.getByText("Review preferences", { exact: true }).click();
    await rows.click();
    await expect(page.getByText("Item 1 of 24", { exact: true })).toBeVisible();
    const requests = () =>
      page.evaluate(
        () => (window as Window & { reviewRequests: string[] }).reviewRequests,
      );
    let queried = (await requests())
      .filter((url) => url.startsWith("/v2/watch-review/episodes?"))
      .map((s) => new URL(s, "http://localhost").searchParams);
    expect(
      queried.filter((q) => q.has("episode")).map((q) => q.get("limit")),
    ).toEqual(["24"]);
    expect(
      queried
        .filter((q) => !q.has("episode"))
        .every((q) => q.get("limit") === "12"),
    ).toBe(true);
    const skip = page.getByRole("button", { name: "Skip for now" });
    for (let i = 0; i < 24; i++) await skip.click();
    await expect(
      page.getByRole("heading", { name: "Set complete" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue episode" }).click();
    await expect(
      page.getByText("Set 2 · Item 1 of 24", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Saved cue 24", { exact: true })).toBeVisible();
    queried = (await requests())
      .filter((url) => url.startsWith("/v2/watch-review/episodes?"))
      .map((s) => new URL(s, "http://localhost").searchParams);
    expect(
      queried.filter((q) => q.has("episode")).map((q) => q.has("after")),
    ).toEqual([false, true]);
    expect(await requests()).not.toContain("/v2/watch-review");
    expect(
      (await requests()).filter((path) => path === "/v2/episodes"),
    ).toHaveLength(1);
    await page.getByRole("button", { name: "Back to episodes" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toBeFocused();
    await shelf.page().getByRole("button", { name: "Back to shows" }).click();
    await search.fill("");
    await expect(shows).toHaveCount(12);
    if (info.project.use.isMobile) {
      await page.locator("main").evaluate((el) => {
        el.scrollTop = 400;
        window.scrollTo(0, 250);
      });
      const metrics = await page
        .getByRole("navigation", { name: "Main", exact: true })
        .last()
        .evaluate((nav) => ({
          bottom: nav.getBoundingClientRect().bottom,
          viewport: window.visualViewport?.height ?? innerHeight,
          outer: scrollY,
        }));
      expect(metrics.outer).toBe(0);
      expect(Math.abs(metrics.bottom - metrics.viewport)).toBeLessThan(2);
    }
  },
);

test(
  "old servers wait for explicit loading " +
    "and reuse one result across pages",
  async ({ page }) => {
    await useManualPaging(page);
    await page.goto("/qa/?largeShelf&legacyReview");
    const load = page.getByRole("button", { name: "Download saved reviews" });
    await expect(load).toBeVisible();
    await expect(page.getByRole("searchbox")).toBeVisible();
    await expect(
      page.getByText("This server downloads your saved reviews together."),
    ).toBeVisible();
    const count = () =>
      page.evaluate(
        () =>
          (
            window as Window & { reviewRequests: string[] }
          ).reviewRequests.filter((x) => x === "/v2/watch-review").length,
      );
    expect(await count()).toBe(0);
    await load.focus();
    await load.press("Enter");
    const shelf = page.getByRole("region", { name: "Episodes", exact: true });
    await expect(shelf.locator("button[data-show]")).toHaveCount(12);
    await expect(shelf.getByRole("heading").first()).toBeFocused();
    await shelf.getByRole("button", { name: "Load more", exact: true }).click();
    await expect(shelf.locator("button[data-show]")).toHaveCount(20);
    await shelf.getByRole("searchbox").fill("Antihero");
    await expect(shelf.locator("button[data-show]")).toHaveCount(1);
    expect(await count()).toBe(1);
  },
);

test(
  "applies a search entered during " + "the first saved-episode download",
  async ({ page }) => {
    await page.goto("/qa/?largeShelf&legacyReview&holdSaved");
    const shelf = page.getByRole("region", { name: "Episodes", exact: true });
    await shelf.getByRole("button", { name: "Download saved reviews" }).click();
    const search = shelf.getByRole("searchbox");
    await search.fill("Antihero");
    // A debounced shelf request is now waiting for the old server's item list.
    await expect(shelf.getByText("Loading shows…")).toBeVisible();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa:release-saved")),
    );
    const show = shelf.getByRole("button", { name: "Antihero", exact: true });
    await expect(show).toBeVisible();
    await expect(search).toBeFocused();
    await show.click();
    await expect(
      shelf.getByRole("button", {
        name: "Review Antihero, S01E02, 56 items ready",
      }),
    ).toBeVisible();
    const calls = await page.evaluate(
      () => (window as Window & { reviewRequests: string[] }).reviewRequests,
    );
    expect(calls.filter((path) => path === "/v2/watch-review")).toHaveLength(1);
  },
);

test(
  "an existing discovery opt-in reads " + "one recent recording on entry",
  async ({ page }) => {
    await page.goto("/qa/?largeShelf&discover=1&enabledDiscoveries");
    const calls = () =>
      page.evaluate(
        () => (window as Window & { reviewRequests: string[] }).reviewRequests,
      );
    await expect
      .poll(
        async () =>
          (await calls()).filter((path) => path === "/v2/watch-review/discover")
            .length,
      )
      .toBeGreaterThanOrEqual(3);
    const requests = await calls();
    const recordings = requests.filter((path) =>
      path.startsWith("/v2/library/recent-episodes?"),
    );
    expect(recordings).toHaveLength(1);
    expect(
      new URL(recordings[0], "http://localhost").searchParams.get("limit"),
    ).toBe("1");
    expect(requests.filter((path) => path === "/v2/episodes")).toHaveLength(1);
    expect(requests).not.toContain("/v2/watch-review");
    const preferences = page
      .locator("details")
      .filter({
        has: page.getByRole("heading", { name: "Review preferences" }),
      })
      .first();
    await expect(preferences).not.toHaveAttribute("open", "");
  },
);

test("pauses episode preparation while the app is in the background", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let visible = true;
    Object.defineProperty(document, "visibilityState", {
      get: () => (visible ? "visible" : "hidden"),
      configurable: true,
    });
    window.addEventListener(
      "qa:review-request",
      (e) => {
        if (
          !(e as CustomEvent<string>).detail.startsWith(
            "/v2/watch-review/episodes?",
          )
        )
          return;
        if (visible) {
          visible = false;
          document.dispatchEvent(new Event("visibilitychange"));
        }
      },
      { capture: true },
    );
    window.addEventListener("qa:foreground", () => {
      visible = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  });
  await page.goto("/qa/?largeShelf&preparing=2");
  const preparing = page.getByText("Preparing your saved episodes…");
  await expect(preparing).toBeVisible();
  const count = () =>
    page.evaluate(
      () =>
        (window as Window & { reviewRequests: string[] }).reviewRequests.filter(
          (url) => url.startsWith("/v2/watch-review/episodes?"),
        ).length,
    );
  await page.waitForTimeout(900);
  expect(await count()).toBe(1);
  const foreground = () =>
    page.evaluate(() => window.dispatchEvent(new Event("qa:foreground")));
  await foreground();
  await expect.poll(count).toBe(2);
  await page.waitForTimeout(1000);
  expect(await count()).toBe(2);
  // A filter change cancels the hidden retry. Only the new query resumes.
  await page.getByRole("searchbox").fill("Antihero");
  await expect(page.getByText("Loading shows…")).toBeVisible();
  expect(await count()).toBe(2);
  await foreground();
  await expect(
    page.getByRole("button", { name: "Antihero", exact: true }),
  ).toBeVisible();
  expect(await count()).toBe(3);
});

test(
  "opens an older collection directly from its labeled " + "Review menu action",
  async ({ page }) => {
    await useManualPaging(page);
    await page.goto("/qa/?surface=menu&largeShelf&legacyReview");
    const entry = page.getByRole("button", { name: /^Review by episode/ });
    await expect(entry).toContainText("Download saved reviews");
    const downloads = () =>
      page.evaluate(
        () =>
          (
            window as Window & { reviewRequests: string[] }
          ).reviewRequests.filter((path) => path === "/v2/watch-review").length,
      );
    expect(await downloads()).toBe(0);
    await entry.click();
    const dialog = page.getByRole("dialog", { name: "Download saved reviews" });
    await expect(dialog).toBeVisible();
    expect(await downloads()).toBe(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await downloads()).toBe(0);
    await entry.click();
    await dialog
      .getByRole("button", { name: "Download saved reviews", exact: true })
      .click();
    await expect(page.locator("button[data-show]")).toHaveCount(12);
    await expect(
      page.getByRole("button", { name: "Download saved reviews" }),
    ).toHaveCount(0);
    expect(await downloads()).toBe(1);
  },
);

test("download from subtitle options requires confirmation", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  const count = () =>
    page.evaluate(
      () =>
        (window as Window & { reviewRequests: string[] }).reviewRequests.filter(
          (path) => path === "/v2/watch-review",
        ).length,
    );
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const request = async () => {
    await click("Review options");
    await click("Words from subtitles");
    await click("Download saved reviews");
  };
  await request();
  await page.keyboard.press("Escape");
  await request();
  expect(await count()).toBe(0);
  await click("Download saved reviews");
  const shelf = page.getByRole("region", { name: "Episodes", exact: true });
  await expect(shelf.locator("button[data-show]").first()).toBeVisible();
  expect(await count()).toBe(1);
});
