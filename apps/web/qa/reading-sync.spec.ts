import { test, expect } from "@playwright/test";

test("Reading opens locally and retry restores cloud books", async ({
  page,
}) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
  await page.goto("/qa/reading.html?failReading=once");
  await expect(page.getByRole("status")).toContainText(
    "save progress on this device",
  );
  await expect(
    page.getByRole("heading", { name: "A place for your next good read" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add your first book" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "No books saved on this device" }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sync now", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path:
      `../../.test-runtime/reading/visual/` +
      `${test.info().project.name}/library-unavailable.png`,
  });
  await page.getByRole("button", { name: "Retry sync", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /雨上がりの散歩/ }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("a local import uploads once when Reading returns", async ({ page }) => {
  const missing = "/qa/reading.html?failReading=missing";
  await page.goto(missing);
  await page.getByRole("button", { name: "＋ Add a book" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a book" });
  await dialog.getByLabel("Text or aligned transcript").setInputFiles({
    name: "On-device reading.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        title: "On-device reading",
        lang: "ja",
        sentences: [{ text: "雨です。" }, { text: "晴れです。" }],
      }),
    ),
  });
  await dialog.getByRole("button", { name: "Add to my library" }).click();
  await expect(
    page.getByRole("heading", { name: "On-device reading", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toContainText("晴れです。");
  await page.goto(missing);
  const book = page.getByRole("button", { name: /On-device reading/ });
  await expect(book).toBeVisible();
  await book.click();
  await expect(
    page.getByRole("heading", { name: "On-device reading", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("savi.qa.reading.remote")),
  ).toBeNull();
  await page.goto("/qa/reading.html");
  await expect(
    page.getByRole("button", { name: /On-device reading/ }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const books = JSON.parse(
          localStorage.getItem("savi.qa.reading.remote") ?? "[]",
        ) as { document: { title: string }; progress: { sentence: number } }[];
        return books
          .filter((b) => b.document.title === "On-device reading")
          .map((b) => b.progress.sentence);
      }),
    )
    .toEqual([1]);
});
