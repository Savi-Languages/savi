import { test, expect } from "@playwright/test";
import { catLookup } from "../readingLookups";

test("Continue reading identifies books in another language", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const records = ["ja", "es"].map((lang, i) => ({
      document: {
        id: `aaaaaaaa-0000-4000-8000-00000000000${i}`,
        title: lang === "ja" ? "春の雨" : "Lluvia de primavera",
        author: "",
        lang,
        sentences: [{ text: "1" }, { text: "2" }],
      },
      progress: {
        sentence: 1,
        audioMs: 0,
        audioFileId: null,
        startedAtMs: 10,
        bookmarks: [],
        archived: false,
        finished: false,
      },
      version: 1,
      updatedAtMs: 10,
    }));
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify(records));
  });
  await page.goto("/qa/reading.html");
  const shelf = page.getByRole("region", { name: "Continue reading" });
  await expect(shelf.getByRole("button", { name: /春の雨/ })).toBeVisible();
  await expect(shelf.getByRole("button")).toHaveCount(2);
  await expect(shelf.getByRole("button", { name: /Lluvia/ })).toContainText(
    "Español",
  );
  await page.evaluate(() =>
    localStorage.setItem(
      "savi.lang." + JSON.stringify([location.origin, "reading-qa"]),
      "es",
    ),
  );
  await page.reload();
  await expect(shelf.getByRole("button", { name: /Lluvia/ })).toBeVisible();
  await expect(shelf.getByRole("button", { name: /春の雨/ })).toContainText(
    "日本語",
  );
});

test("older reads stay accessible below the three most recent", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const records = Array.from({ length: 6 }, (_, i) => ({
      document: {
        id: `aaaaaaaa-0000-4000-8000-00000000000${i}`,
        title: `Book ${i + 1}`,
        author: "",
        lang: "ja",
        sentences: [{ text: "雨です。" }, { text: "猫です。" }],
      },
      progress: {
        sentence: 1,
        audioMs: 0,
        audioFileId: null,
        startedAtMs: 10,
        lastReadAtMs: i + 10,
        bookmarks: [],
        archived: false,
        finished: false,
      },
      version: 1,
      updatedAtMs: 10,
    }));
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify(records));
  });
  await page.goto("/qa/reading.html");
  const shelf = page.getByRole("region", { name: "Continue reading" });
  await expect(shelf.getByRole("button")).toHaveCount(3);
  await expect(shelf.getByRole("button").first()).toContainText("Book 6");
  await expect(shelf.getByRole("button").first().locator("strong")).toHaveText(
    "Book 6",
  );
  for (let i = 1; i <= 6; i++) {
    await expect(
      page.getByRole("button", { name: RegExp("Book " + i) }),
    ).toHaveCount(1);
  }
  const grid = shelf.locator(".reading-continue-grid");
  expect(
    await grid.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.getByRole("button", { name: /Book 1/ }).click();
  await expect(page.getByRole("heading", { name: "Book 1" })).toBeVisible();
});

test("cached titles appear while a library refresh is pending", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await expect(book).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("savi.qa.reading.remote", "[]");
  });
  await page.goto("/qa/reading.html?holdLibrary");
  await expect(page.locator("html")).toHaveAttribute(
    "data-qa-holding-library",
    "true",
  );
  await expect(book).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("qa-release-library")),
  );
  await expect(book).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add your first book" }),
  ).toBeVisible();
});

test("preview dictionary does not substitute rain for other words", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", catLookup).click();
  await expect(
    page.getByRole("dialog", { name: "猫", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: /^cat$/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: /^rain$/ }),
  ).toHaveCount(0);
});
