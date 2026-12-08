import { expect, test } from "@playwright/test";

test("the library keeps the shows shortcut beside its heading when it fits",
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/qa/reading.html");
    const shelf = page.getByRole("heading", { name: "Your library" });
    const shows = page.getByRole("button", { name: "Read from your shows" });
    const search = page.getByRole("textbox", {
      name: "Search reading library",
    });
    await expect(search).toBeInViewport();
    const heading = (await shelf.boundingBox())!;
    const button = (await shows.boundingBox())!;
    expect(button.height).toBeGreaterThanOrEqual(48);
    expect(button.x).toBeGreaterThanOrEqual(heading.x + heading.width);
    const headingCenter = heading.y + heading.height / 2;
    expect(headingCenter).toBeGreaterThan(button.y);
    expect(headingCenter).toBeLessThan(button.y + button.height);
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addStyleTag({
      content: ".reading-shelf-heading > * { font-size: 200% }",
    });
    await expect(shows).toBeInViewport({ ratio: 1 });
    await expect(search).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(320);
    await shows.click();
    await expect(page.getByRole("heading", { name: "Read from your shows" }))
      .toBeVisible();
    await page.getByRole("button", { name: "← Reading", exact: true }).click();
    await expect(shows).toBeFocused();
  });

test("returning from a book restores its visible keyboard position", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const books = Array.from({ length: 36 }, (_, i) => ({
      document: {
        id: "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
        title: "Library book " + String(i + 1).padStart(2, "0"),
        lang: "ja", sentences: [{ text: "雨。" }],
      },
      progress: {
        sentence: 0, audioMs: 0, bookmarks: [], archived: false,
        finished: false, audioFileId: null,
      },
      version: 1, updatedAtMs: i + 1,
    }));
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify(books));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/reading.html");
  const book = page.getByRole("button", { name: /Library book 25/ });
  await expect(book).toHaveText("Library book 25");
  await page.getByRole("button", { name: "Book details" }).click();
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
  await page.addInitScript(() => localStorage.setItem("savi.lang", "es"));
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
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify([{
      document: {
        id: "12345678-1234-4123-8123-123456789012",
        title: "Shelved", lang: "ja", sentences: [{ text: "雨。" }],
      },
      progress: {
        sentence: 0, audioMs: 0, bookmarks: [],
        archived: true, finished: false, audioFileId: null,
      },
      version: 1, updatedAtMs: 1,
    }]));
  });
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: "View archived books" }).click();
  await expect(page.getByRole("button", { name: /Shelved/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Archived", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
});

test("an online-only title explains its first offline open", async ({
  page,
}) => {
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await page.goto("/qa/reading.html");
  await expect(book).toBeVisible();
  await page.goto("/qa/reading.html?failReading=offline");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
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
  const search = page.getByRole("textbox", { name: "Search reading library" });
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
    const mark = status.locator(".savi-loading-mark");
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute("aria-hidden", "true");
    const label = await status.innerText();
    expect(label.trim().length).toBeGreaterThan(0);
    await expect(mark).toHaveCSS("animation-name", "savi-loading-turn");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(mark).toHaveCSS("animation-name", "none");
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
