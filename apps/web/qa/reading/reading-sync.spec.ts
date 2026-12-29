import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";

test("accepting cloud progress restores it without a new write", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/qa/reading.html?conflictProgressOnce");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const confirm = page.getByRole("button", { name: "Use selected position" });
  await expect(confirm).toBeDisabled();
  await page.getByRole("radio", { name: /Cloud copy/ }).check();
  await expect(page.getByLabel("Position preview")).toContainText("Passage 8");
  await confirm.click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page.getByRole("button", { name: "Book contents" }).click();
  await expect(page.getByLabel("Go to passage")).toHaveValue("8");
  await expect(
    page.getByRole("button", { name: /^Passage 8\b/ }),
  ).toBeVisible();
  await page.clock.runFor(1500);
  await page.getByRole("button", { name: "Close Book contents" }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("button", { name: /雨上がりの散歩/ }),
  ).toBeVisible();
  const { savedVersion, cloudVersion } = await page.evaluate(() => ({
    savedVersion: JSON.parse(localStorage.getItem("savi.qa.reading.remote")!)[0]
      .version,
    cloudVersion: Number(sessionStorage.getItem("qa.cloud-version")),
  }));
  expect(savedVersion).toBe(cloudVersion);
});

test("Reading opens locally and retry restores cloud books", async ({
  page,
}) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
  await page.goto("/qa/reading.html?failReading=once");
  await expect(page.getByRole("status")).toContainText(
    "Progress is saved on this device",
  );
  await expect(page.getByRole("heading", { name: "No books yet" })).toHaveCount(
    0,
  );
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
  await openBookImport(page);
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
  await page.getByRole("button", { name: "Book options" }).click();
  await page.getByRole("button", { name: "Reader settings" }).click();
  await page.getByText("Word study", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Retry word highlighting" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Close Reader settings" }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  const resume = page.getByRole("region", { name: "Continue reading" });
  await expect(
    resume.getByRole("button", { name: "On-device reading" }),
  ).toBeVisible();
  await expect(resume).not.toContainText("晴れです。");
  await page.getByRole("button", { name: "Book display" }).click();
  await page.getByRole("switch", { name: "Show details" }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(resume).toContainText("晴れです。");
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

test("device position keeps bookmarks from the other copy", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() =>
    localStorage.setItem("soak.appearance", "dark"),
  );
  await page.goto("/qa/reading.html?conflictProgressOnce");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const sheet = page.getByRole("dialog", { name: "Choose your place" });
  await sheet.getByRole("radio", { name: /This device/ }).check();
  await expect(sheet.getByLabel("Position preview")).toContainText("Passage 1");
  await expect(sheet.getByLabel("Position preview")).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("compare.png") });
  await sheet.getByRole("button", { name: "Use selected position" }).click();
  await expect(sheet).toBeHidden();
  const saved = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("savi.qa.reading.remote")!)[0].progress,
  );
  expect(saved.sentence).toBe(0);
  expect(saved.bookmarks).toContain(7);
});
