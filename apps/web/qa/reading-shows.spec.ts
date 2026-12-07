import { test, expect } from "@playwright/test";
const heading = /S01E01/;
test("show and episode lists keep independent scroll positions", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto("/qa/reading.html?shows&longShelf");
  await page.getByRole("button", { name: /Read from your shows/ }).click();
  const main = page.getByRole("main");
  const scroll = () => main.evaluate((el) => Math.round(el.scrollTop));
  const show = page.getByRole("button", { name: /Series 33/ });
  await show.scrollIntoViewIfNeeded();
  await expect.poll(scroll).toBeGreaterThan(100);
  const shelfTop = await scroll();
  await show.click();
  const first = page.getByRole("button", { name: /S01E01/ });
  await expect(first).toBeInViewport();
  expect(await scroll()).toBe(0);
  const episode = page.getByRole("button", { name: /S01E20/ });
  await episode.scrollIntoViewIfNeeded();
  await expect.poll(scroll).toBeGreaterThan(100);
  const episodeTop = await scroll();
  await episode.click();
  await expect(page.getByRole("heading", { name: /S01E20/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to episodes" }).click();
  await expect(episode).toBeInViewport();
  await expect.poll(async () => Math.abs(await scroll() - episodeTop))
    .toBeLessThan(3);
  await page.getByRole("button", { name: "← Your shows" }).click();
  await expect(show).toBeInViewport();
  await expect.poll(async () => Math.abs(await scroll() - shelfTop))
    .toBeLessThan(3);
});

async function openFirst(page: import("@playwright/test").Page, query = "") {
  await page.goto("/qa/reading.html?shows" + query);
  await page.getByRole("button", { name: /Read from your shows/ }).click();
  await page.getByRole("button", { name: /QA Show/ }).click();
  const rows = page.locator(".reading-episode-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("S01E01");
  await expect(rows.nth(1)).toContainText("S01E02");
  await rows.first().click();
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
}
test("a revised episode keeps bookmarks on the same line", async ({ page }) => {
  await openFirst(page);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const original = new URL(page.url()).pathname;
  await button("Book contents").click();
  const jump = page.getByLabel("Go to passage", { exact: true });
  await jump.fill("25");
  await button("Go").click();
  await button("Open passage 25").click();
  await button("Add bookmark for passage 25").click();
  await page.getByRole("button", { name: /^Close Passage / }).click();
  await button("Back to episodes").click();
  await expect(
    page.getByRole("heading", { name: "QA Show", exact: true }),
  ).toBeVisible();
  await openFirst(page, "&updatedTrack");
  expect(new URL(page.url()).pathname).not.toBe(original);
  await button("Book contents").click();
  await expect(jump).toHaveValue("26");
  await expect(page.getByRole("button", { name: /^26 ·/ })).toContainText(
    "第25節",
  );
  await jump.fill("1");
  await button("Go").click();
  const firstLine = page.locator('[data-sentence="0"]');
  await expect(firstLine).toContainText("雨");
  const base = await firstLine.evaluate((line) => {
    const copy = line.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("rt").forEach((guide) => guide.remove());
    return copy.textContent;
  });
  expect(base).toContain("雨が止んだ");
});

test("cold links keep the show and a book's parent", async ({ page }) => {
  test.slow();
  await openFirst(page);
  const bookPath = new URL(page.url()).pathname;
  const showPath = bookPath.slice(0, bookPath.lastIndexOf("/"));
  // Serve the isolated QA entry at the actual app URL on a fresh navigation.
  // The normal production entry at that URL requires a signed-in account.
  await page.route("**/reading/shows/**?shows", async (route) => {
    const url = new URL("/qa/reading.html?shows", page.url()).href;
    const response = await route.fetch({ url });
    const html = (await response.text()).replace(
      "<head>", '<head><base href="/qa/">',
    );
    await route.fulfill({ response, body: html });
  });
  await page.goto(bookPath + "?shows");
  await page.getByRole("button", { name: "Back to episodes" }).click();
  const show = page.getByRole("heading", { name: "QA Show", exact: true });
  await expect(show).toBeVisible();
  await page.goto(showPath + "?shows");
  await expect(show).toBeVisible();
  await expect(page.locator(".reading-episode-row")).toHaveCount(3);
  await page.goto("/reading/shows/" + "0".repeat(16) + "?shows");
  await expect(page.getByText("This show has no saved episodes."))
    .toBeVisible();
  await page.getByRole("button", { name: "← Your shows" }).click();
  await expect(page.getByRole("button", { name: /QA Show/ })).toBeVisible();
});

test("show → episode → resume preview → next episode", async ({ page }) => {
  await openFirst(page);
  const source = page.getByText(/Original subtitle transcript/);
  await expect(source).toBeHidden();
  await page.getByRole("button", { name: "Reader settings" }).click();
  await page.getByText("Audiobook", { exact: true }).click();
  await expect(source).toContainText("Audio for some passages");
  await page.getByRole("button", { name: "Close Reader settings" }).click();
  await expect(
    page.getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Open passage 25", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to episodes" }).click();
  // Back returns to the episode list when opened through a show.
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
  await page.getByRole("button", { name: "← Reading", exact: true }).click();
  const resume = page.getByRole("region", { name: "Continue reading" });
  await expect(resume).toContainText("第25節");
  await page.goto("/qa/reading.html?shows");
  await resume.getByRole("button", { name: /S01E01/ }).click();
  await expect(
    page.getByRole("button", { name: "Open passage 25", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("60");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page
    .getByRole("button", { name: "Finish episode", exact: true })
    .click();
  await page.getByRole("button", { name: /Next episode:.*S01E02/ }).click();
  await expect(page.getByRole("heading", { name: /S01E02/ })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test(
  "old server retains source and " + "progress locally without lossy upload",
  async ({ page }) => {
    await openFirst(page, "&oldReadingServer");
    await page.getByRole("button", { name: "Back to episodes" }).click();
    await page
      .getByRole("button", { name: "← Your shows", exact: true })
      .click();
    await page.getByRole("button", { name: "← Reading", exact: true }).click();
    await expect(
      page.getByText(/cloud sync needs a server update/),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("savi.qa.reading.remote") ?? "[]",
          ).filter((r: any) => r.document.source).length,
      ),
    ).toBe(0);
    await page.goto("/qa/reading.html?shows&oldReadingServer");
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  },
);

test(
  "explicit audio download plays after the show library becomes " +
    "unavailable",
  async ({ page }) => {
    await openFirst(page);
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page.getByText("Audiobook", { exact: true }).click();
    await page
      .getByRole("button", { name: "Save episode audio offline", exact: true })
      .click();
    await expect(
      page.getByText("Episode audio saved for offline listening.", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    await page.goto("/qa/reading.html?shows&libraryOffline");
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  },
);

test("resume previews include a show opened in another language", async ({
  page,
}) => {
  await openFirst(page, "&showLanguage=en");
  await page.getByRole("button", { name: "Back to episodes" }).click();
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
  await page.getByRole("button", { name: "← Reading", exact: true }).click();
  const search = page.getByLabel("Search reading library");
  await search.fill("　Ｓ０１Ｅ０１　");
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toContainText("S01E01");
  await search.fill("　Ｓａｖｉ　");
  await expect(page.getByRole("button", { name: /雨上がりの散歩/ }))
    .toBeVisible();
});

test(
  "a slow audio load preserves the " + "saved playback position on resume",
  async ({ page }) => {
    // The Android QA recording has a real seek table. Delay its normal HTTP
    // requests so the test covers loading without changing media decoding.
    await page.route(/\/qa-audio(?:-[\w-]+)?\.m4a(?:\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await route.continue();
    });
    await openFirst(page, "&slowAudio");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const timeline = page.getByLabel("Audio position", { exact: true });
    await expect.poll(async () => Number(await timeline.getAttribute("max")))
      .toBeGreaterThan(5000);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await timeline.fill("5000");
    await expect(timeline).toHaveValue("5000");
    await page.getByRole("button", { name: "Back to episodes" }).click();
    await page
      .getByRole("button", { name: "← Your shows", exact: true })
      .click();
    await page.getByRole("button", { name: "← Reading", exact: true }).click();
    await page.goto("/qa/reading.html?shows&slowAudio");
    // Capture the first actual media seek. Sampling after a remote browser
    // has received Pause also counts playback during the test round trip.
    await page.evaluate(() => {
      document.addEventListener(
        "seeking",
        (event) => {
          const media = event.target as HTMLMediaElement;
          media.dataset.firstSeek = String(media.currentTime);
        },
        { capture: true, once: true },
      );
    });
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(async () =>
      Number(await page.locator("audio").getAttribute("data-first-seek")),
    ).toBeCloseTo(5, 0);
    await expect.poll(async () => Number(await timeline.inputValue()))
      .toBeGreaterThanOrEqual(4900);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    expect(Number(await timeline.inputValue())).toBeGreaterThanOrEqual(4900);
  },
);
