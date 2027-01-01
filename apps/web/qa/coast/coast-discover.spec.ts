import { expect, test, type Page } from "@playwright/test";

test("Forecasts keeps search steady and returns to the filtered list", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks" +
      "&coastForecast",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Discover" })).toHaveCount(0);
  await button("Forecasts").click();
  await expect(page.locator(".simulation-summary")).toHaveCount(1);
  await button("Sort and filter").click();
  await page.getByRole("slider", { name: /Minimum gains/ }).fill("45");
  await button("Show results").click();
  await expect(page.getByText("0 of 1 shown")).toBeVisible();

  const add = button("New forecast");
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Find a title" });
  const category = dialog.getByRole("group", { name: "Search category" });
  await category.getByRole("button", { name: "Movies" }).click();
  await expect(dialog.getByLabel("Film name")).toBeVisible();
  await category.getByRole("button", { name: "Shows" }).click();
  const search = dialog.getByLabel("Show name");
  const before = await search.boundingBox();
  await search.fill("夕暮れ");
  const after = await search.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(4);
  await search.press("Enter");
  await expect(dialog.getByText("Search results")).toBeVisible();
  await expect(dialog.getByText("夕暮れの灯台")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("0 of 1 shown")).toBeVisible();
  await button("Clear filters").click();
  await expect(page.locator(".simulation-summary")).toHaveCount(1);
  await expect(button("How forecasts work")).toBeVisible();
  await page.locator(".simulation-summary").click();
  const modes = page.getByRole("button", { name: /^(Show )?table$/i });
  await expect(modes).toHaveCount(1);
  await button("Table").click();
  const table = page.getByRole("table", {
    name: "Words gained by frequency rank",
  });
  await expect(table.locator("tbody td")).toHaveText(["5", "0", "10"]);
  await button("Chart").click();
  await expect(table).toBeHidden();
  await button("Remove forecast").click();
  await button("Keep").click();
  await expect(page.getByText("Expected gain").first()).toBeVisible();
  await button("Remove forecast").click();
  await button("Remove").click();
  await expect(page.getByText("No shows yet")).toBeVisible();
});

test("explains missing measurements and keeps hidden titles", async ({
  page,
}, info) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks",
  );
  await page.getByText("Filter picks", { exact: true }).click();
  const search = page.getByLabel("Title, topic or author");
  await search.fill("missing-title-xyz");
  await expect(
    page.getByText("No more titles in this selection."),
  ).toBeVisible();
  await page.getByLabel("Maximum duration").selectOption("5");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByLabel("Maximum duration")).toHaveValue("");
  await page.screenshot({
    path: info.outputPath("picks.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks",
  );
  await page.getByRole("button", { name: "Show hidden titles" }).click();
  await expect(
    page.getByRole("button", { name: "Hide", exact: true }),
  ).toBeVisible();
});

const picks = "/qa/reading.html?shows&library&coastAccount&savedPicks";
const records = "savi.qa.reading.remote";
test("hiding a pick survives an updated transcript", async ({ page }) => {
  const route = picks + "&coastEpisodeProgress";
  await page.goto(route);
  const hide = page.getByRole("button", { name: "Hide", exact: true });
  await hide.click();
  await expect(hide).toHaveCount(0);
  await page.evaluate((key) => {
    localStorage.setItem(
      key,
      JSON.stringify([
        {
          document: {
            id: "22222222-2222-4222-8222-222222222222",
            title: "Revised transcript",
            author: "An updated edition",
            lang: "ja",
            sentences: [{ text: "雨。" }],
          },
          progress: {
            sentence: 0,
            audioMs: 0,
            bookmarks: [],
            archived: false,
            finished: false,
            audioFileId: null,
          },
          version: 1,
          updatedAtMs: 10,
        },
      ]),
    );
  }, records);
  await page.goto(route);
  const restore = page.getByRole("button", { name: "Show hidden titles" });
  await expect(restore).toBeVisible();
  await expect(hide).toHaveCount(0);
  await restore.click();
  await expect(page.getByText("Revised transcript")).toBeVisible();
  await expect(hide).toBeVisible();
});

test("filters measured picks using the current place", async ({
  page,
}, info) => {
  const route = picks + "&vocabulary";
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((key) => {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(
      key,
      JSON.stringify([
        {
          document: {
            id: "11111111-1111-4111-8111-111111111111",
            title: "A morning walk through the school garden",
            author: "Synthetic" + "LongAuthor".repeat(7),
            lang: "ja-JP",
            sentences: Array.from({ length: 40 }, (_, i) => ({
              text: i < 20 ? "猫。" : "[music] 学校。",
              startMs: i * 2000,
              endMs: i * 2000 + (i < 20 ? 500 : 1000),
            })),
          },
          progress: {
            sentence: 0,
            audioMs: 0,
            bookmarks: [],
            archived: false,
            finished: false,
            audioFileId: null,
          },
          version: 1,
          updatedAtMs: 1,
        },
      ]),
    );
  }, records);
  await page.goto(route);
  const pick = page.locator(".discover-page > article");
  await expect(pick).toContainText("Familiarity unavailable");
  await page.getByRole("button", { name: "Open book" }).click();
  const reader = page.getByRole("article", { name: "Book text" });
  await expect(reader).toBeVisible();
  // Opening a book writes its own checkpoint. Finish that write before
  // advancing the simulated shelf, or the reader can overwrite the fixture.
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key)!)[0].version,
        records,
      ),
    )
    .toBeGreaterThan(1);
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(reader).toHaveCount(0);
  // Another device has advanced the position beyond the cached sample.
  await page.evaluate((key) => {
    const rows = JSON.parse(localStorage.getItem(key)!);
    rows[0].version++;
    rows[0].updatedAtMs = Date.now();
    rows[0].progress.sentence = 20;
    rows[0].progress.lastReadAtMs = rows[0].updatedAtMs;
    localStorage.setItem(key, JSON.stringify(rows));
  }, records);
  await page.goto(route);
  await expect(pick.locator(".coast-pick-preview")).toHaveText(
    "[music] 学校。",
  );
  await expect(pick).toContainText("60 words/min", { timeout: 12000 });
  await expect(pick).toContainText("100% familiar among 1");
  await page.getByText("Filter picks", { exact: true }).press("Enter");
  await page.getByLabel("Language tag").selectOption("ja-JP");
  await page.getByLabel("Maximum duration").selectOption("5");
  await page.getByLabel("Maximum pace").selectOption("100");
  await page.getByLabel("Minimum familiarity").selectOption("90");
  await expect(pick).toBeVisible();
  await page.getByLabel("Title, topic or author").fill("garden");
  await expect(pick).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).press("Enter");
  await expect(page.getByLabel("Minimum familiarity")).toHaveValue("");
  await page.getByText("Filter picks", { exact: true }).press("Enter");
  await pick.scrollIntoViewIfNeeded();
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    const text = pick.locator("p").first();
    expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("discovery-" + theme + ".png"),
      animations: "disabled",
    });
  }
});

const catalog = picks + "&coastForecast&catalogPilot";
const catalogFilm = "Moonlight station";
const catalogShow = "Moonlight " + "Express".repeat(8);

test("catalog retries, restores shows and opens the right film", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((key) => localStorage.setItem(key, "[]"), records);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Find a title" });
  const query = dialog.getByLabel("Show name");
  const hide = button("Hide " + catalogShow + " 2024");
  await page.goto(catalog);
  await expect(
    page.getByText(/No more titles in this selection/),
  ).toBeVisible();
  await expect(page.locator(".discover-page > article")).toHaveCount(0);
  await button("Search catalog").press("Enter");
  await expect(dialog.getByText(/Language, pace and transcript/)).toBeVisible();
  await query.fill("Moon");
  await query.press("Enter");
  await expect(dialog.getByText(/isn't configured/)).toBeVisible();
  await expect(hide).toHaveCount(0);
  await button("Retry search").press("Enter");
  await expect(hide).toBeVisible();
  await hide.focus();
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    const list = dialog.locator(".coast-title-search");
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("catalog-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await hide.press("Enter");
  await expect(query).toBeFocused();
  await expect(dialog.getByText(/All matching titles/)).toBeVisible();
  await page.goto(catalog);
  await button("Search catalog").click();
  await query.fill("Moon");
  await query.press("Enter");
  await button("Retry search").click();
  await expect(dialog.getByText(/All matching titles/)).toBeVisible();
  await dialog.getByRole("button", { name: "Movies", exact: true }).click();
  const film = dialog.getByLabel("Film name");
  await film.fill("Moon");
  await film.press("Enter");
  const result = dialog.getByRole("button", { name: /^Moonlight station/ });
  await expect(result).toBeVisible();
  await expect(dialog.getByText("Show hidden matches")).toHaveCount(0);
  await result.click();
  const plan = page.getByRole("dialog", { name: "Viewing plan" });
  await expect(plan.getByRole("heading", { name: catalogFilm })).toBeVisible();
  await expect(plan.getByText(/98 min/)).toBeVisible();
  await plan.getByRole("button", { name: "Back", exact: true }).click();
  await dialog.getByRole("button", { name: "Shows", exact: true }).click();
  await query.fill("Moon");
  await query.press("Enter");
  await button("Show hidden matches").click();
  await expect(hide).toBeVisible();
});

async function twoSavedTexts(page: Page, first: string, second: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    ({ key, titles }) => {
      if (localStorage.getItem(key)) return;
      const rows = titles.map((title, i) => ({
        document: {
          id: i
            ? "33333333-3333-4333-8333-333333333333"
            : "44444444-4444-4444-8444-444444444444",
          title,
          author: "Test",
          lang: "ja",
          sentences: [
            "学校。",
            i ? "猫。" : "学校。",
            i ? "猫。" : "学校。",
          ].map((text) => ({ text })),
        },
        progress: {
          sentence: 0,
          audioMs: 0,
          bookmarks: [],
          archived: false,
          finished: false,
          audioFileId: null,
        },
        version: 1,
        updatedAtMs: 1,
      }));
      localStorage.setItem(key, JSON.stringify(rows));
    },
    { key: records, titles: [first, second] },
  );
}

test("full saved texts explain coverage and open the preparation line", async ({
  page,
}, info) => {
  const first = "School";
  const second = "Garden " + "Footpath".repeat(6);
  await twoSavedTexts(page, first, second);
  const route = picks + "&vocabulary&comparePicks";
  const top = page.locator(".discover-page > article");
  const order = page.getByLabel("Pick order");
  await page.goto(route);
  await expect(top).toContainText("Balanced");
  await expect(top.locator("h2")).toHaveText(first);
  await order.selectOption("harder");
  await expect(top.locator("h2")).toHaveText(second);
  await expect(top).toContainText("Harder first");
  await order.selectOption("easier");
  await expect(top.locator("h2")).toHaveText(first);
  await page.goto(route + "&learnedCat");
  await expect(top).toContainText("Balanced");
  await expect(top.locator("h2")).toHaveText(second);
  await page.goto(route);
  await expect(top).toContainText("Balanced");
  await expect(top.locator("h2")).toHaveText(first);
  const name = "Compare saved titles";
  await page.getByRole("button", { name }).press("Enter");
  const comparison = page.getByRole("dialog", { name });
  await expect(comparison.getByText("100% of 3 word uses")).toBeVisible();
  await expect(comparison.getByText("33.3% of 3 word uses")).toBeVisible();
  await expect(comparison.getByText(/could reach 100%/)).toBeVisible();
  const link = comparison.getByRole("button", { name: /猫.*2 uses.*Line 2/ });
  await link.focus();
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    const body = comparison.locator(".pick-comparison");
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("compare-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await link.press("Enter");
  const active = page.locator('.reading-passage[aria-current="true"]');
  await expect(active).toHaveAttribute("data-sentence", "1");
  await expect(active).toContainText("猫");
});

test("later ratings compare frozen picks after reading both titles", async ({
  page,
}, info) => {
  const route = picks + "&vocabulary&comparePicks";
  await twoSavedTexts(page, "School", "Garden");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const check = "Check my picks";
  const dialog = page.getByRole("dialog", { name: check });
  const fits = dialog.getByText("Recommended had fewer misses.");
  await page.goto(route);
  await button("Recommendations").click();
  await page
    .getByLabel("Difficulty", { exact: true })
    .selectOption("Challenging");
  await button("See my picks").click();
  const top = page.locator(".discover-page > article");
  await expect(top).toContainText("Challenging");
  await expect(top.locator("h2")).toHaveText("Garden");
  await button(check).click();
  await button("Track this pair").click();
  const ranked = dialog.getByText("Recommended first · Garden");
  await expect(ranked).toBeVisible();
  await expect(dialog.getByText("Coverage first · School")).toBeVisible();
  await expect(button("Just right")).toHaveCount(0);

  for (const title of ["Garden", "School"]) {
    await button("Open " + title).click();
    const paper = page.getByRole("region", { name: "Passages", exact: true });
    await paper.press("End");
    if (title === "Garden") await button("Mark book as finished").click();
    await button("Back to reading library").click();
    await expect
      .poll(() =>
        page.evaluate(
          ({ key, title }) => {
            const rows = JSON.parse(localStorage.getItem(key)!);
            return rows.find(
              (b: { document: { title: string } }) =>
                b.document.title === title,
            )?.progress;
          },
          { key: records, title },
        ),
      )
      .toMatchObject({ sentence: 2, finished: title === "Garden" });
    // A later vocabulary update must not rewrite the two predictions.
    await page.goto(route + "&learnedCat");
    await button(check).click();
    await expect(ranked).toBeVisible();
    const group = dialog.getByRole("group", { name: "Rate " + title });
    const rating = title === "Garden" ? "Just right" : "Too easy";
    if (title === "Garden") {
      await group.getByRole("button", { name: rating }).focus();
      await page.screenshot({
        path: info.outputPath("rating.png"),
        animations: "disabled",
      });
    }
    await group.getByRole("button", { name: rating }).click();
    await expect(dialog.getByText("Your rating · " + rating)).toBeVisible();
    if (title === "Garden") await expect(fits).toHaveCount(0);
  }
  // Navigation replaced the URL. Reopen the same QA route and account.
  await page.goto(route + "&learnedCat");
  await button(check).press("Enter");
  await expect(fits).toBeVisible();
  await expect(dialog.getByText(/Recommended 0 · Coverage 1/)).toBeVisible();
  await expect(dialog.getByText(/0 of 1 pair with both/)).toBeVisible();
  await expect(button("Track this pair")).toHaveCount(0);
  const body = dialog.locator(".pick-comparison");
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    await page.screenshot({
      path: info.outputPath("checks-" + theme + ".png"),
      animations: "disabled",
    });
  }
});
