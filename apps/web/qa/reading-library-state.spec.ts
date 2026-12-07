import { expect, test } from "@playwright/test";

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
  await expect(page.getByRole("button", { name: /雨上がりの散歩/ })).toBeVisible();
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
