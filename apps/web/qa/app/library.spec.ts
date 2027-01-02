import { test, expect } from "@playwright/test";

test("Home opens one reader and returns to Home", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Home" }).click();
  const card = page.locator(".continueHero");
  await expect(card).toContainText("雨上がりの散歩");
  for (const part of [card.locator(".heroart"), card.locator("strong")]) {
    await part.click();
    await expect(page).toHaveURL(/\/reading\/11111111-1111-4111-8111-1{12}$/);
    await page.getByRole("button", { name: "Back to Home" }).click();
    await expect(page).toHaveURL(/\/home$/);
  }
  await nav.getByRole("button", { name: "Stats" }).click();
  const tabs = page.getByRole("navigation", { name: "Stats sections" });
  await tabs.getByRole("button", { name: "Saved" }).click();
  await expect(page).toHaveURL(/\/stats\/saved$/);
  await page.getByRole("button", { name: "Passages", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Saved passages", exact: true }),
  ).toBeVisible();
});

test("Home opens the selected Up next title", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&coastHome");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Home" })
    .click();
  const queue = page.getByRole("region", { name: "Up next" });
  await queue.getByRole("button", { name: /北へ向かう列車/ }).click();
  await expect(page).toHaveURL(/\/reading\/11111111-1111-4111-8111-1{11}2$/);
  await page.getByRole("button", { name: "Back to Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("Home has a real Library destination before the first book", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("savi.qa.reading.remote", "[]"),
  );
  await page.goto("/qa/reading.html?shows&library");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Home" }).click();
  const browse = page.getByRole("button", { name: /Find something to read/ });
  await expect(browse).toBeVisible();
  await expect(page.getByRole("region", { name: "Up next" })).toHaveCount(0);
  await browse.click();
  await expect(nav.getByRole("button", { name: "Library" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("Home keeps long and repeated names within the cover", async ({
  page,
}) => {
  const title = "海辺で拾った小さな青い瓶に入っていた手紙".repeat(4);
  await page.addInitScript((label) => {
    const record = {
      document: {
        id: "11111111-1111-4111-8111-111111111111",
        title: label + " S01E02",
        author: label,
        lang: "ja",
        sentences: [{ text: "朝、海に行った。" }],
      },
      progress: {
        sentence: 0,
        audioMs: 0,
        finished: false,
        archived: false,
        audioFileId: null,
        bookmarks: [],
      },
      version: 1,
      updatedAtMs: 1,
    };
    const book = (digit: string, title: string, author: string) => ({
      ...record,
      document: {
        ...record.document,
        id: record.document.id.slice(0, -1) + digit,
        title,
        author,
      },
    });
    const episode = {
      ...record,
      updatedAtMs: 3,
      document: {
        ...record.document,
        source: {
          kind: "episode",
          episodeId: "episode",
          episodeKey: "show/episode",
          captureId: null,
          showKey: "show",
          showTitle: label,
          adapterVersion: 1,
          transcriptHash: "1".repeat(64),
          sidecarHash: "2".repeat(64),
          audioMd5: null,
          transcriptScope: "raw-track",
          audioCoverage: "none",
        },
      },
    };
    localStorage.setItem(
      "savi.qa.reading.remote",
      JSON.stringify([
        episode,
        book("2", "Radio S01E02", ""),
        book("3", "Ada — Notes", "Ada"),
      ]),
    );
  }, title);
  await page.goto("/qa/reading.html?shows&library");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Home" })
    .click();
  const story = page.getByRole("button", { name: /^Start reading/ });
  await expect(story).toHaveAccessibleName(
    "Start reading " + title + " Season 1 · Episode 2 1 passage",
  );
  await expect(story.locator("strong")).toHaveText(title);
  const queue = page.getByRole("region", { name: "Up next" });
  for (const book of ["Radio S01E02", "Ada — Notes"]) {
    const cover = queue.getByRole("button", { name: new RegExp("^" + book) });
    await expect(cover.locator("strong")).toHaveText(book);
  }
  const width = await story.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(width).toBeLessThanOrEqual(1);
});

test("one library opens the same episode in either mode", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library");
  const nav = page.getByRole("navigation", { name: "Main" });
  // The fixture seeds IndexedDB before it mounts the app.
  await nav.waitFor();
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  await expect(nav.getByRole("button")).toHaveCount(wide ? 8 : 5);
  await expect(nav.getByRole("button", { name: "Discover" })).toHaveCount(0);
  const library = nav.getByRole("button", { name: "Library" });
  await expect(library).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: /QA Show/ }).click();
  const show = new URL(page.url()).pathname;
  expect(show).toMatch(/^\/relisten\/show\/[0-9a-f]{16}$/);
  const episode = page.locator(".episode-card").filter({ hasText: "S01E02" });
  const details = episode.getByRole("button", { name: /^Recording details/ });
  const listen = episode.getByRole("button", { name: /^Play queue/ });
  const read = episode.getByRole("button", { name: /^Open/ });
  await expect(episode.locator(".episode-title")).toContainText(
    "A walk after rain",
  );
  await expect(read).toHaveAccessibleName(/Open S01E02.*A walk after rain/);
  await expect(read).toBeVisible();
  await expect(details).toBeVisible();
  await expect(episode.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
  expect(
    await episode.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  const queueBox = (await details.boundingBox())!;
  const openBox = (await read.boundingBox())!;
  expect(openBox.x + openBox.width).toBeLessThanOrEqual(queueBox.x);
  expect(Math.min(queueBox.height, openBox.height)).toBeGreaterThanOrEqual(44);
  await read.click();
  await expect(page.getByRole("heading", { name: /S01E02/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to episodes" }).click();
  await expect(page).toHaveURL(new RegExp(show + "$"));
  await expect(read).toContainText("Started");
  await details.click();
  await expect(episode.getByRole("button", { name: /^Delete/ })).toBeVisible();
  await listen.click();
  await expect(
    page.getByRole("button", { name: "Player settings" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(show + "$"));
  await page.getByRole("button", { name: "Back to shows" }).click();
  await page.getByRole("button", { name: "Books", exact: true }).click();
  await expect(library).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /Add a book/ })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toContainText("QA Show");
});

test("Listen returns to the multilingual show", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&showLanguage=en");
  await page.getByRole("button", { name: "Show options" }).click();
  await page.getByLabel("Show language").selectOption("all");
  await page.getByRole("button", { name: /QA Show/ }).click();
  const show = new URL(page.url()).pathname;
  await page
    .getByRole("button", { name: /Recording details for S01E02/ })
    .click();
  await page.getByRole("button", { name: /Play queue from S01E02/ }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(show + "$"));
  await expect(page.getByRole("button", { name: /Open S01E02/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to shows" }).click();
  await expect(page.getByLabel("Show language")).toHaveValue("all");
});

test("the shelf pages by title and continues on scroll", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&pagedShows");
  const titles = page.locator(".showCard");
  const main = page.locator('[data-scroll="page:shows"]');
  const pages = page.locator("body");
  await expect(titles).toHaveCount(13);
  await expect(pages).toHaveAttribute("data-show-pages", "01");
  await expect(page.getByText("Load more shows")).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "Find a show" });
  await search.fill("no such show");
  await expect(titles).toHaveCount(0);
  await search.clear();
  await expect(titles).toHaveCount(13);
  const nav = page.getByRole("navigation", { name: "Main" });
  const before = await nav.boundingBox();
  const names = titles.locator("strong");
  const initial = await names.allTextContents();
  await main.evaluate((el) => {
    // The first page can extend less than 120px below a desktop viewport.
    // Still scroll forward so the shelf receives a real scroll event.
    el.scrollTop = Math.max(1, el.scrollHeight - el.clientHeight - 120);
  });
  await expect(titles).toHaveCount(21);
  await expect(pages).toHaveAttribute("data-show-pages", "0123");
  await main.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(titles).toHaveCount(29);
  await expect(pages).toHaveAttribute("data-show-pages", "01234");
  await expect(page.locator(".show-shelf-tail")).toHaveCount(0);
  expect(await nav.boundingBox()).toEqual(before);
  expect((await names.allTextContents()).slice(0, 13)).toEqual(initial);
  await page.getByRole("button", { name: "Books", exact: true }).click();
  await page.getByRole("button", { name: "Shows", exact: true }).click();
  await expect(titles).toHaveCount(29);
  await expect(pages).toHaveAttribute("data-show-pages", "01234");
});

test("a failed scroll keeps titles until retry", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&pagedShows&failPage");
  const titles = page.locator(".showCard");
  await expect(titles).toHaveCount(13);
  await page.locator('[data-scroll="page:shows"]').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const retry = page.getByRole("button", { name: "Retry recordings" });
  await expect(retry).toBeVisible();
  await expect(titles).toHaveCount(13);
  await expect(page.locator("body")).toHaveAttribute("data-show-pages", "012");
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(titles.nth(16)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute(
    "data-show-pages",
    /^0122/,
  );
});

test("the empty Books shelf opens the real book importer", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("savi.qa.reading.remote", "[]");
  });
  await page.goto("/qa/reading.html?shows&library");
  await page.getByRole("button", { name: "Books", exact: true }).click();
  await expect(page.getByText("Your first book")).toBeVisible();
  await page.getByRole("button", { name: /Add a book/ }).click();
  await expect(page.getByRole("dialog", { name: "Add a book" })).toBeVisible();
});

test("Search opens saved lines and filters other languages", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library&searchItems");
  const main = page.getByRole("navigation", { name: "Main" });
  await main.getByRole("button", { name: "Home" }).click();
  await page
    .getByRole("button", { name: "Search", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Search", exact: true });
  await expect(
    dialog.getByRole("button", { name: /鏡.*mirror/ }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: /miroir/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Lines", exact: true }).click();
  await dialog.getByRole("searchbox").fill("ようだった");
  await dialog.getByRole("button", { name: /海は鏡/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Encounter history", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("searchbox")).toHaveValue("ようだった");
});

test("Coast library import, recording details and cancellation", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library");
  const dialog = (name: string) =>
    page.getByRole("dialog", { name, exact: true });
  await page
    .getByRole("button", { name: "Import", exact: true })
    .first()
    .click();
  const add = dialog("Add to Soak");
  await expect(add).toBeVisible();
  await add.getByRole("button", { name: /Paste text/ }).click();
  const paste = dialog("Paste text");
  const submit = paste.getByRole("button", { name: "Add to library" });
  await expect(submit).toBeDisabled();
  await paste.getByLabel("Passage").fill("海は鏡のようだった。");
  await expect(submit).toBeEnabled();
  await page.keyboard.press("Escape");
  await add.getByRole("button", { name: /Add a book/ }).click();
  await expect(dialog("Add a book")).toBeVisible();
  await page.keyboard.press("Escape");
  await add.getByRole("button", { name: /Choose a show/ }).click();
  await page
    .getByRole("button", { name: /QA Show/ })
    .first()
    .click();
  await page
    .getByRole("button", { name: /Recording details for S01E02/ })
    .click();
  const details = dialog("Recording details");
  await details.getByRole("button", { name: /^Delete / }).click();
  const remove = dialog("Remove recording");
  await expect(remove.getByText(/transcript/)).toBeVisible();
  await remove.getByRole("button", { name: "Cancel" }).click();
  await expect(remove).toHaveCount(0);
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: /Recording details for S01E02/ }),
  ).toBeVisible();
});

test("Paste uses the reading library and opens the imported passage", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library");
  await page
    .getByRole("button", { name: "Import", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Paste text/ }).click();
  const paste = page.getByRole("dialog", { name: "Paste text" });
  await paste.getByLabel("Passage").fill("灯台の光が海を照らした。");
  await paste.getByLabel("Title", { exact: true }).fill("灯台の光");
  await paste.getByRole("button", { name: "Files", exact: true }).click();
  const files = page.getByRole("dialog", { name: "Add a book" });
  await expect(files.getByText("Storage and sync")).toHaveCount(1);
  await files.getByRole("button", { name: "Paste", exact: true }).click();
  await expect(paste.getByLabel("Passage")).toHaveValue(
    "灯台の光が海を照らした。",
  );
  await paste
    .getByRole("button", { name: "Add to library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "灯台の光", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".reading-passage").first()).toContainText(
    "海を照らした",
  );
});

test("Saved encounters open the selected line in either mode", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&searchItems&savedOrigin",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click();
  await button("Saved").click();
  const item = page.locator(".saved-entry").first();
  await item.click();
  await expect(page.locator(".encounter dd").last()).toHaveText("Learning");
  await button("Read").click();
  await expect(button("Read")).toHaveAttribute("aria-pressed", "true");
  await button("Back to Saved").click();
  await item.click();
  await button("Listen").click();
  await expect(page.locator(".reader-timeline input")).toHaveValue("4000");
  await expect(page.locator(".coast-listen-copy")).toContainText("鏡");
  await button("Back to Saved").click();
  await expect(item).toBeVisible();
});

test("Missing episode stays available for retry and returns to shows", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library&missingEpisode");
  const retry = page.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(
    page.getByRole("heading", { name: /episode isn’t in your library/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "All shows" }).click();
  await expect(
    page.getByRole("button", { name: "Shows", exact: true }),
  ).toBeVisible();
});

test("remove only a download without losing the episode", async ({ page }) => {
  await page.route("**/v2/episodes/**", (route) =>
    route.request().url().endsWith("/audio")
      ? route.fulfill({
          path: "../mobile/public/qa-audio.m4a",
          contentType: "audio/mp4",
        })
      : route.fulfill({
          json: {
            title: "夕暮れの灯台",
            lang: "ja",
            lines: [{ text: "灯台", startMs: 0, endMs: 9000 }],
          },
        }),
  );
  await page.goto("/qa/reading.html?shows&library&coastShelf");
  await page
    .getByRole("button", { name: /海辺の手紙/ })
    .first()
    .click();
  await page
    .getByRole("button", { name: /Recording details for S1E1/ })
    .click();
  const info = page.getByRole("dialog", { name: "Recording details" });
  const download = info.getByRole("button", { name: "Download for offline" });
  await download.click();
  await expect(info.getByRole("button", { name: /Downloaded/ })).toBeVisible();
  const open = info.getByRole("button", { name: /^Delete / });
  await open.click();
  const remove = page.getByRole("dialog", { name: "Remove recording" });
  const only = remove.getByRole("button", { name: /Only remove/ });
  await expect(only).toBeVisible();
  await remove.getByRole("button", { name: "Cancel" }).click();
  await open.click();
  await only.click();
  await expect(download).toBeVisible();
  await open.click();
  await expect(only).toHaveCount(0);
  await expect(remove).toContainText("夕暮れの灯台");
});
