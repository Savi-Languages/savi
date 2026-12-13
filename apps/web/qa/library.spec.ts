import { test, expect } from "@playwright/test";

test("one library opens the same episode in either mode", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library");
  const nav = page.getByRole("navigation", { name: "Main" });
  // The fixture seeds IndexedDB before it mounts the app.
  await nav.waitFor();
  await expect(nav.getByRole("button")).toHaveCount(4);
  const library = nav.getByRole("button", { name: "Library" });
  await expect(library).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: /QA Show/ }).click();
  const show = new URL(page.url()).pathname;
  expect(show).toMatch(/^\/relisten\/show\/[0-9a-f]{16}$/);
  const episode = page.locator(".episode-card").filter({ hasText: "S01E02" });
  const listen = episode.getByRole("button", { name: /^Listen/ });
  const read = episode.getByRole("button", { name: /^Read/ });
  await expect(episode.locator(".episode-title")).toContainText(
    "A walk after rain",
  );
  await expect(read).toHaveAccessibleName(/Read S01E02.*A walk after rain/);
  await expect(read).toBeVisible();
  await expect(listen).toBeVisible();
  await expect(episode.getByRole("button", { name: /^Delete/ })).toBeVisible();
  expect(
    await episode.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  // Both modes must remain distinct tap targets even on the narrowest phone.
  const playBox = (await listen.boundingBox())!;
  const readBox = (await read.boundingBox())!;
  expect(playBox.y).toBe(readBox.y);
  expect(playBox.x + playBox.width).toBeLessThanOrEqual(readBox.x);
  expect(Math.min(playBox.height, readBox.height)).toBeGreaterThanOrEqual(44);
  await read.click();
  await expect(page.getByRole("heading", { name: /S01E02/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to episodes" }).click();
  await expect(page).toHaveURL(new RegExp(show + "$"));
  await expect(read).toContainText("Started");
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
  await page.getByLabel("Show language").selectOption("all");
  await page.getByRole("button", { name: /QA Show/ }).click();
  const show = new URL(page.url()).pathname;
  await page.getByRole("button", { name: /Listen to S01E02/ }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(show + "$"));
  await expect(page.getByRole("button", { name: /Read S01E02/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to shows" }).click();
  await expect(page.getByLabel("Show language")).toHaveValue("all");
});

test("the shelf pages by title and continues on scroll", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&pagedShows");
  const titles = page.locator(".show-tile");
  const main = page.locator("main");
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
  const titles = page.locator(".show-tile");
  await expect(titles).toHaveCount(13);
  await page.locator("main").evaluate((el) => {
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

test("the empty Books shelf hides manual imports", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("savi.qa.reading.remote", "[]");
  });
  await page.goto("/qa/reading.html?shows&library");
  await page.getByRole("button", { name: "Books", exact: true }).click();
  await expect(page.getByText("No books yet")).toBeVisible();
  await expect(page.getByText(/Add a book|Add your first book/)).toHaveCount(0);
  await expect(page.getByText(/Add a text/)).toHaveCount(0);
});
