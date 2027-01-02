import { expect, test } from "@playwright/test";

test("both shelves fit on a narrow screen with large text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/qa/reading.html?shows");
  await page.addStyleTag({
    content: ".shelftabs > button { font-size: 150% }",
  });
  const shows = page.getByRole("button", { name: "Shows", exact: true });
  const books = page.getByRole("button", { name: "Books", exact: true });
  await expect(shows).toBeInViewport({ ratio: 1 });
  await expect(books).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel("Search reading library")).toBeInViewport();
  await shows.click();
  await expect(shows).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Show options" }).click();
  await expect(page.getByLabel("Show language")).toBeInViewport();
  await page.keyboard.press("Escape");
  expect(
    await page.getByRole("main").evaluate((el) => el.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await books.click();
  await expect(books).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Search reading library")).toBeInViewport();
});

test("returning from a book restores its visible keyboard position", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const books = Array.from({ length: 36 }, (_, i) => ({
      document: {
        id: "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
        title: "Library book " + String(i + 1).padStart(2, "0"),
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
      updatedAtMs: i + 1,
    }));
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify(books));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /Library book 25/ });
  await expect(book.locator("strong")).toHaveText("Library book 25");
  await page.getByRole("button", { name: "Book display" }).click();
  await page.getByRole("switch", { name: "Show details" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(book).toContainText("1 passage");
  await book.scrollIntoViewIfNeeded();
  await book.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(book).toBeFocused();
  await expect(book).toBeInViewport({ ratio: 0.9 });
  await expect(book).toContainText("Passage 1 of 1");
});

test("the empty shelf explains a different learning language", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "savi.lang." + JSON.stringify([location.origin, "reading-qa"]),
      "es",
    ),
  );
  await page.goto("/qa/reading.html");
  await expect(
    page.getByRole("heading", {
      name: "No books in this language",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Add your first book",
    }),
  ).toHaveCount(0);
});

test("an archived-only shelf opens the existing books", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "savi.qa.reading.remote",
      JSON.stringify([
        {
          document: {
            id: "12345678-1234-4123-8123-123456789012",
            title: "Shelved",
            lang: "ja",
            sentences: [{ text: "雨。" }],
          },
          progress: {
            sentence: 0,
            audioMs: 0,
            bookmarks: [],
            archived: true,
            finished: false,
            audioFileId: null,
          },
          version: 1,
          updatedAtMs: 1,
        },
      ]),
    );
  });
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: "View archived books" }).click();
  await expect(page.getByRole("button", { name: /Shelved/ })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Archived", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("an online-only title explains its first offline open", async ({
  page,
}) => {
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await page.goto("/qa/reading.html");
  await expect(book).toBeVisible();
  await page.goto("/qa/reading.html?failReading=offline");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Online only" })).toContainText(
    "雨上がりの散歩",
  );
  await book.click();
  await expect(page.getByRole("alert")).toHaveText(
    "This book hasn’t downloaded yet.",
  );
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.goto("/qa/reading.html");
  await book.click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
});

test("an interrupted library scan offers a working retry", async ({ page }) => {
  await page.addInitScript(() => {
    const openCursor = IDBObjectStore.prototype.openCursor;
    let interrupted = false;
    IDBObjectStore.prototype.openCursor = function (...args) {
      const request = openCursor.apply(this, args);
      if (this.transaction.db.name === "savi-reading-cache")
        request.addEventListener("success", () => {
          if (!interrupted && !request.result) {
            interrupted = true;
            this.transaction.abort();
          }
        });
      return request;
    };
  });
  await page.goto("/qa/reading.html");
  await expect(page.getByRole("alert")).toContainText("reading library");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /雨上がりの散歩/ }),
  ).toBeVisible();
});

test("an interrupted book read can reopen the same book", async ({ page }) => {
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await expect(book).toBeVisible();
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (
        this.transaction.db.name === "savi-reading-cache" &&
        String(key).includes(":book:")
      ) {
        IDBObjectStore.prototype.get = get;
        request.addEventListener("success", () => this.transaction.abort());
      }
      return request;
    };
  });
  await book.click();
  await expect(page.getByRole("alert")).toContainText("read from this device");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
});

test("returning from a book keeps the current library search", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  const search = page.getByRole("searchbox", {
    name: "Search reading library",
  });
  const filter = page
    .getByRole("group", { name: "Reading status" })
    .getByRole("button", { name: "Reading", exact: true });
  await search.fill("散歩");
  await filter.click();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(search).toHaveValue("散歩");
  await expect(filter).toHaveAttribute("aria-pressed", "true");
});

test("empty filters explain where the books went", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toBeVisible();
  for (const status of ["Finished", "Archived"]) {
    await page.getByRole("button", { name: status, exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: `No ${status.toLowerCase()} books`,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Continue reading" }),
    ).toHaveCount(0);
  }
});

test(
  "library progress animates without changing " +
    "its announcement and " +
    "respects reduced motion",
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/qa/reading.html?holdLibrary");
    const status = page
      .getByRole("status")
      .filter({ has: page.locator(".savi-loading") })
      .first();
    const mark = status.locator(".coast-wave");
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("aria-hidden", "true");
    const label = await status.innerText();
    expect(label.trim().length).toBeGreaterThan(0);
    const background = () =>
      mark.evaluate((node) => getComputedStyle(node).backgroundImage);
    expect(await background()).toContain("loop");
    const root = page.locator("html");
    await root.evaluate((el) => el.setAttribute("data-reduce-motion", ""));
    expect(await background()).not.toContain("loop");
    expect(await background()).not.toBe("none");
    await root.evaluate((el) => el.removeAttribute("data-reduce-motion"));
    expect(await background()).toContain("loop");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await background()).not.toContain("loop");
    expect(await background()).not.toBe("none");
    await expect(status).toHaveText(label);
    await expect(page.locator("html")).toHaveAttribute(
      "data-qa-holding-library",
      "true",
    );
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa-release-library")),
    );
    await expect(mark).toHaveCount(0);
  },
);

test("online books open when the shelf index cannot be saved", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key?) {
      if (
        this.transaction.db.name === "savi-reading-cache" &&
        typeof key === "string" &&
        key.endsWith(":index")
      )
        throw new DOMException("Storage is full", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await expect(book).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await book.click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
});

test("access revoked on resume hides the shelf until retry succeeds", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await expect(book).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.qaDenyLibrary = "true";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("sign in");
  await expect(book).toHaveCount(0);
  await page.evaluate(() => {
    delete document.documentElement.dataset.qaDenyLibrary;
  });
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(book).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("book options open the requested title from the shelf", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?coastHome");
  const book = page.locator(".reading-book").filter({
    hasText: "北へ向かう列車",
  });
  await book.getByRole("button", { name: "Book options" }).click();
  const tools = page.getByRole("dialog", { name: "Book options" });
  await tools.getByRole("button", { name: "Book details" }).click();
  await expect(page.getByRole("dialog")).toContainText("北へ向かう列車");
});
