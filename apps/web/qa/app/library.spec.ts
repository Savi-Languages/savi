import { probeReadingWav, readingWavBytes } from "../readingWav";
import { test, expect, type Page, type TestInfo } from "@playwright/test";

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
  const saved = dialog.locator("section").filter({
    has: page.getByRole("heading", { name: "Saved lines" }),
  });
  await expect(saved.getByRole("button", { name: /海は鏡/ })).toBeVisible();
  await expect(dialog.getByText(/古い字幕/)).toHaveCount(0);
  await saved.getByRole("button", { name: /海は鏡/ }).click();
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
  const history = page.getByRole("dialog", { name: "Encounter history" });
  await expect(history).toContainText("鏡");
  await button("Listen").click();
  await expect(page.locator(".reader-timeline input")).toHaveValue("4000");
  await expect(page.locator(".coast-listen-copy")).toContainText("鏡");
  await button("Back to Saved").click();
  await expect(history).toContainText("鏡");
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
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
  await info.getByRole("button", { name: /Playback source/ }).click();
  const source = page.getByRole("dialog", { name: "Playback source" });
  await expect(
    source.getByRole("button", { name: /^On device/ }),
  ).toBeEnabled();
  await expect(
    source.getByRole("button", { name: /^Original capture/ }),
  ).toBeEnabled();
  await source.getByRole("button", { name: /Close Playback source/ }).click();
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

async function openDownloads(page: Page, single = false) {
  const body = Buffer.from(readingWavBytes());
  await page.emulateMedia({ reducedMotion: "reduce" });
  const calls: string[] = [];
  await page.route("**/v2/episodes/**", (route) => {
    calls.push(route.request().url());
    return route.request().url().endsWith("/audio")
      ? route.fulfill({ body, contentType: "audio/wav" })
      : route.fulfill({
          json: {
            title: "夕暮れの灯台",
            lang: "ja",
            lines: single
              ? [{ index: 0, text: "灯台の光", startMs: 1500, endMs: 5500 }]
              : [
                  {
                    index: 0,
                    text: "灯台の光",
                    startMs: 0,
                    endMs: 1200,
                    sourceStartMs: 35000,
                  },
                  {
                    index: 1,
                    text: "海の声",
                    startMs: 2000,
                    endMs: 9000,
                    sourceStartMs: 42000,
                  },
                ],
          },
        });
  });
  await page.goto("/qa/reading.html?shows&library&coastShelf");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Downloads").click();
  const filter = page.getByRole("group", { name: "Show downloads" });
  await expect(filter.getByRole("button", { pressed: true })).toHaveText(
    "On device",
  );
  await button("Updates").click();
  await expect(page.getByText("No updates found.")).toBeVisible();
  await button("All").click();
  const entry = page
    .locator(".download-page article")
    .filter({
      hasText: "夕暮れの灯台",
    })
    .first();
  return { body, button, calls, entry };
}

// In a private WebKit context the cache names survive navigation but the
// entries disappear. Use a fresh, automatically removed disk profile for
// tests that reopen a saved recording after navigation.
const savedPlayback = test.extend({
  context: async (
    { playwright, browserName, baseURL, viewport, isMobile, hasTouch },
    use,
  ) => {
    const context = await playwright[browserName].launchPersistentContext("", {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    });
    try {
      await use(context);
    } finally {
      await context.close();
    }
  },
});

savedPlayback(
  "Saved playback still opens after host disconnect",
  async ({ page }, info) => {
    const { entry, calls } = await openDownloads(page);
    await entry.getByRole("button", { name: "Download audio" }).click();
    await expect(entry.getByText("Remove download")).toBeVisible();
    calls.length = 0;
    await page.goto("/qa/reading.html?shows&library&coastShelf&libraryOffline");
    await page.getByRole("button", { name: "Show options" }).click();
    await page.getByLabel("Show language").selectOption("all");
    await page
      .getByRole("button", { name: /海辺の手紙/ })
      .first()
      .click();
    await page
      .getByRole("button", { name: /Recording details for S1E1/ })
      .click();
    await page.getByRole("button", { name: /Playback source/ }).click();
    const source = page.getByRole("dialog", { name: "Playback source" });
    const original = source.getByRole("button", { name: /^Original capture/ });
    await expect(original).toBeDisabled();
    await expect(original).toContainText("Reconnect to your computer");
    const saved = source.getByRole("button", { name: /^On device/ });
    await expect(saved).toBeEnabled();
    if (info.project.name === "desktop") {
      await page.setViewportSize({ width: 870, height: 740 });
    }
    await saved.focus();
    await expect(saved).toBeFocused();
    expect(
      await source.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.coast = value;
      }, theme);
      await page.screenshot({
        path: info.outputPath("saved-source-" + theme + ".png"),
        animations: "disabled",
      });
    }
    await saved.press("Enter");
    await expect(page.getByText("灯台の光").first()).toBeVisible();
    await expect(page.locator("audio").first()).toHaveAttribute(
      "src",
      /^blob:/,
    );
    expect(calls.filter((url) => url.includes("/audio"))).toEqual([]);
  },
);

test("Downloads retries a full storage failure by keyboard", async ({
  page,
}, info) => {
  const { entry, button, calls } = await openDownloads(page);
  await page.evaluate(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = async function () {
      Cache.prototype.put = put;
      throw new DOMException("Synthetic quota", "QuotaExceededError");
    };
  });
  const download = entry.getByRole("button", { name: "Download audio" });
  await download.click();
  const warning = page.locator(".download-page").getByRole("alert");
  await expect(warning).toContainText("Storage is full");
  await expect(warning).toContainText("夕暮れの灯台");
  await expect(download).toBeEnabled();
  const retry = button("Retry download");
  await button("All").focus();
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    await page.screenshot({
      path: info.outputPath("download-retry-" + theme + ".png"),
      animations: "disabled",
    });
  }
  const fits = await warning.evaluate((el) => {
    const node = document.createTextNode("LongRecordingTitle".repeat(8));
    el.prepend(node);
    const fits = el.scrollWidth <= el.clientWidth;
    node.remove();
    return fits;
  });
  expect(fits).toBe(true);
  await page.keyboard.press("Enter");
  await expect(entry.getByText("Remove download")).toBeVisible();
  await expect(warning).toHaveCount(0);
  expect(calls.filter((url) => url.endsWith("/audio"))).toHaveLength(2);
  await button("On device").click();
  await expect(entry).toBeVisible();
});

async function downloadOfflineMix(
  page: Page,
  browserName: string,
  info: TestInfo,
  single = false,
) {
  const { body, button, calls, entry } = await openDownloads(page, single);
  await entry.getByRole("button", { name: "Download audio" }).click();
  await expect(entry.getByText("Remove download")).toBeVisible({
    timeout: 30000,
  });
  await button("On device").click();
  await expect(entry).toBeVisible();
  await expect(entry.getByText("Update available")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("downloads.png") });
  const decoder = await page.evaluate(probeReadingWav, body.toString("base64"));
  calls.length = 0;
  // WebKit's offline emulation can block local blob media. Deny every
  // HTTP request directly so local playback still has to use saved bytes.
  await page.route(/^https?:/, (route) => {
    calls.push(route.request().url());
    return route.abort();
  });
  if (browserName !== "webkit") await page.context().setOffline(true);
  await button("Offline mix").click();
  await expect(button("5 min")).toHaveAttribute("aria-pressed", "true");
  if (!single) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    if (info.project.use.hasTouch) await button("10 min").tap();
    else await button("10 min").press("Enter");
    await expect(button("10 min")).toHaveAttribute("aria-pressed", "true");
    const choices = page.getByRole("group", { name: "Material" });
    await button("Difficult").focus();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const fits = await choices.getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const text = document.createRange();
        text.selectNodeContents(button);
        return (
          text.getClientRects().length === 1 &&
          button.scrollWidth <= button.clientWidth &&
          button.getBoundingClientRect().height >= 44
        );
      }),
    );
    expect(fits).toEqual([true, true, true, true]);
    for (const theme of ["dark", "light"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.coast = value;
      }, theme);
      await page.screenshot({
        path: info.outputPath("mix-choices-" + theme + ".png"),
        animations: "disabled",
      });
    }
    await button("Difficult").click();
    await button("Build mix").click();
    await expect(page.getByText(/No difficult lines fit/)).toBeVisible();
    await expect(button("Play mix")).toHaveCount(0);
    await button("Any material").click();
    await expect(button("Any material")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  await button("Build mix").click();
  return { button, entry, calls, decoder };
}

savedPlayback(
  "offline mix restores its paused clip after the app reloads",
  async ({ page }) => {
    const { entry, calls, button } = await openDownloads(page);
    await entry.getByRole("button", { name: "Download audio" }).click();
    await expect(entry.getByText("Remove download")).toBeVisible();
    await button("On device").click();
    await button("Offline mix").click();
    await button("10 min").click();
    await button("Build mix").click();
    await button("Skip").click();
    const cursor = page.getByRole("slider", { name: "Clip position" });
    await cursor.fill("1700");
    await expect(cursor).toHaveValue("1700");
    // Discard React and the active blob URLs. Allow the test shell to
    // reload, but take the source offline and deny episode requests.
    await page.goto("about:blank");
    calls.length = 0;
    await page.unroute("**/v2/episodes/**");
    await page.route("**/v2/episodes/**", (route) => {
      calls.push(route.request().url());
      return route.abort();
    });
    await page.goto("/qa/reading.html?shows&library&coastShelf&libraryOffline");
    await button("Downloads").click();
    await button("Offline mix").click();
    await expect(button("10 min")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/2 of 2 ·/)).toBeVisible();
    await expect(cursor).toHaveValue("1700");
    await expect(button("Pause mix")).toHaveCount(0);
    await button("Open scene").click();
    await expect(page.locator(".mix-scene mark")).toHaveText("海の声");
    await expect(cursor).toHaveValue("1700");
    expect(calls).toEqual([]);
  },
);

test("two devices resume a mix using only the account setting", async ({
  page,
  browser,
  browserName,
  baseURL,
  viewport,
  isMobile,
  hasTouch,
}, info) => {
  const prepare = async (p: Page) => {
    const { entry, button } = await openDownloads(p);
    await entry.getByRole("button", { name: "Download audio" }).click();
    await expect(entry.getByText("Remove download")).toBeVisible({
      timeout: 30000,
    });
    await button("On device").click();
    await button("Offline mix").click();
    await expect(button("Build mix")).toBeEnabled();
    return button;
  };
  const first = await prepare(page);
  await first("10 min").click();
  await first("Build mix").click();
  await first("Skip").click();
  await page.getByRole("slider", { name: "Clip position" }).fill("170");
  const summary = "Continue on another device";
  await page.getByText(summary).click();
  await first("Save to account").click();
  await expect(
    page.getByText("Mix and position saved to your account."),
  ).toBeVisible();

  const setting = await page.evaluate(() => {
    const data = JSON.parse(
      localStorage.getItem("savi.qa.reading.settings") ?? "{}",
    );
    return Object.fromEntries(
      Object.entries(data).filter(([key]) => key.startsWith("offlineMix1_")),
    );
  });
  expect(Object.keys(setting)).toHaveLength(1);
  expect(JSON.stringify(setting)).not.toMatch(/灯台|海の声|blob:|https?:/);
  const second = await browser.newContext({
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  });
  try {
    // Seed only the fake settings service. The other client must download
    // its own copy and cannot access the first client's cache or cursor.
    await second.addInitScript((data) => {
      localStorage.setItem("savi.qa.reading.settings", JSON.stringify(data));
    }, setting);
    const phone = await second.newPage();
    const other = await prepare(phone);
    await expect(
      phone.getByRole("slider", { name: "Clip position" }),
    ).toHaveCount(0);
    await phone.getByText(summary).press("Enter");
    await other("Load from account").click();
    await expect(phone.getByText("Mix and position loaded.")).toBeVisible();
    await expect(other("10 min")).toHaveAttribute("aria-pressed", "true");
    await expect(phone.getByText(/2 of 2 ·/)).toBeVisible();
    await expect(
      phone.getByRole("slider", { name: "Clip position" }),
    ).toHaveValue("170");
    await expect(other("Pause mix")).toHaveCount(0);
    const panel = phone.locator(".mix-transfer");
    await panel.scrollIntoViewIfNeeded();
    for (const theme of ["dark", "light"]) {
      await phone.evaluate((value) => {
        document.documentElement.dataset.coast = value;
      }, theme);
      expect(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await phone.screenshot({
        path: info.outputPath("mix-transfer-" + theme + ".png"),
        animations: "disabled",
      });
    }
    // Restoration alone can pass even if the second player cannot start.
    const decodes = await phone.evaluate(
      probeReadingWav,
      Buffer.from(readingWavBytes()).toString("base64"),
    );
    const network: string[] = [];
    await phone.route(/^https?:/, (route) => {
      network.push(route.request().url());
      return route.abort();
    });
    if (browserName !== "webkit") await second.setOffline(true);
    if (decodes) {
      const cursor = phone.getByRole("slider", { name: "Clip position" });
      await other("Play mix").click();
      await expect
        .poll(async () => Number(await cursor.inputValue()))
        .toBeGreaterThan(170);
      await other("Pause mix").click();
      await expect.poll(() => queuedMixTime(phone)).toBeGreaterThan(0);
      expect(await queuedMixTime(phone)).toBeLessThanOrEqual(7000 - 170);
      await expect(phone.getByText(/2 of 2 ·/)).toBeVisible();
    } else {
      info.annotations.push({
        type: "media capability",
        description: "The receiving browser cannot decode the WAV fixture.",
      });
      await expect(other("Retry")).toBeEnabled();
    }
    expect(network.filter((url) => url.includes("/v2/"))).toEqual([]);
  } finally {
    await second.close();
  }
});

async function queuedMixTime(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("savi-player");
        request.onupgradeneeded = () => request.transaction?.abort();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const rows = db
            .transaction("event_queue")
            .objectStore("event_queue")
            .getAll();
          db.close();
          rows.onerror = () => reject(rows.error);
          rows.onsuccess = () => {
            let total = 0;
            for (const row of rows.result) {
              if (row.payload.source !== "relisten:Offline mix") continue;
              if (
                row.kind !== "session" ||
                row.payload.kind !== "relisten" ||
                row.account !== "reading-qa" ||
                row.payload.id !== row.id
              )
                return reject(new Error("Unexpected mix session"));
              total += row.payload.engagedMs;
            }
            resolve(total);
          };
        };
      }),
  );
}

async function captureMix(page: Page, info: TestInfo) {
  const mix = page.locator(".coast-mix");
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    expect(await mix.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("offline-mix-" + theme + ".png"),
      animations: "disabled",
    });
  }
}

test("Downloads filters and opens the saved transcript offline", async ({
  page,
  browserName,
}, info) => {
  const { button, entry, calls, decoder } = await downloadOfflineMix(
    page,
    browserName,
    info,
  );
  await expect(page.getByText("0:08 total · 0:00 saved")).toBeVisible();
  await expect(page.getByText(/9:52 short of 10:00/)).toBeVisible();
  const scene = page.getByRole("region", { name: "Original scene" });
  if (info.project.use.hasTouch) await button("Open scene").tap();
  else await button("Open scene").press("Enter");
  await expect(scene.locator("mark")).toHaveText("灯台の光");
  await expect(scene).toContainText("0:35");
  await expect(scene).toContainText("海の声");
  await button("Close scene").click();
  await expect(scene).toHaveCount(0);
  if (decoder) {
    await button("Play mix").click();
    await expect(page.getByText(/2 of 2 ·/)).toBeVisible({ timeout: 15000 });
    const seek = page.getByRole("slider", { name: "Clip position" });
    await expect
      .poll(async () => Number(await seek.inputValue()))
      .toBeGreaterThan(0);
    await button("Pause mix").click();
    await expect.poll(() => queuedMixTime(page)).toBeGreaterThan(0);
    const listened = await queuedMixTime(page);
    expect(listened).toBeLessThanOrEqual(8000);
    await seek.fill("0");
    await seek.fill("6999");
    await expect(seek).toHaveValue("6999");
    await page.keyboard.press("Escape");
    await button("Offline mix").click();
    await expect(seek).toHaveValue("6999");
    await expect(button("10 min")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/9:52 short of 10:00/)).toBeVisible();
    await button("Open scene").press("Enter");
    await expect(scene.locator("mark")).toHaveText("海の声");
    await expect(scene).toContainText("0:42");
    await expect(seek).toHaveValue("6999");
    await scene.scrollIntoViewIfNeeded();
    await captureMix(page, info);
    await button("Skip").press("Enter");
    await expect(page.getByText("Mix complete")).toBeVisible();
    expect(await queuedMixTime(page)).toBe(listened);
  } else {
    info.annotations.push({
      type: "media capability",
      description: "The browser cannot decode the independent audio fixture.",
    });
    await expect(page.getByRole("alert")).toContainText("Could not play");
    await button("Skip").click();
    await expect(button("Retry")).toBeEnabled();
    await expect(page.getByText(/2 of 2 ·/)).toBeVisible();
    await captureMix(page, info);
    await button("Skip").click();
    await expect(page.getByText("Mix complete")).toBeVisible();
  }
  expect(calls.filter((url) => new URL(url).pathname.includes("/v2/"))).toEqual(
    [],
  );
  await page.keyboard.press("Escape");
  await entry.getByRole("button", { name: /夕暮れの灯台/ }).click();
  await expect(page.getByText("灯台の光").first()).toBeVisible();
  expect(calls.filter((url) => url.endsWith("/audio"))).toEqual([]);
});

test("a single offline clip replays and stops on Skip", async ({
  page,
  browserName,
}, info) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      Object.assign(window, { mixPlayer: this });
      return play.call(this);
    };
  });
  const { button, calls, decoder } = await downloadOfflineMix(
    page,
    browserName,
    info,
    true,
  );
  await expect(page.getByText("0:04 total · 0:00 saved")).toBeVisible();
  if (!decoder) {
    await expect(button("Retry")).toBeEnabled();
    await button("Skip").click();
    await expect(page.getByText("Mix complete")).toBeVisible();
    await expect(button("Retry")).toBeEnabled();
    expect(
      calls.filter((url) => new URL(url).pathname.includes("/v2/")),
    ).toEqual([]);
    info.annotations.push({
      type: "media capability",
      description: "The browser cannot decode the independent audio fixture.",
    });
    return;
  }
  const seek = page.getByRole("slider", { name: "Clip position" });
  const playback = () =>
    page.evaluate(() => {
      const audio = (window as Window & { mixPlayer?: HTMLMediaElement })
        .mixPlayer;
      return { paused: audio?.paused, at: audio?.currentTime };
    });
  await button("Play mix").click();
  await expect(page.getByText("Mix complete")).toBeVisible({ timeout: 18000 });
  await expect(seek).toHaveValue("0");
  await button("Play mix").click();
  await expect(button("Pause mix")).toBeVisible();
  await expect.poll(async () => (await playback()).at).toBeGreaterThan(1.5);
  await button("Skip").click();
  await expect(page.getByText("Mix complete")).toBeVisible();
  await expect.poll(playback).toEqual({ paused: true, at: 1.5 });
  await expect(seek).toHaveValue("0");
  expect(calls.filter((url) => new URL(url).pathname.includes("/v2/"))).toEqual(
    [],
  );
});
