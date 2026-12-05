import { test, expect } from "@playwright/test";
test("discard a failed text draft and start an audiobook", async ({ page }) => {
  await page.goto("/qa/reading.html");
  const open = page.getByRole("button", { name: "＋ Add a book" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Add a book" });
  await dialog.getByLabel("Text or aligned transcript").setInputFiles({
    name: "broken-book.json",
    mimeType: "application/json",
    buffer: Buffer.from("{broken"),
  });
  await dialog.getByRole("button", { name: "Add to my library" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "Close Add a book" }).click();
  await open.click();
  await expect(dialog.getByText("broken-book.json")).toBeVisible();
  const discard = dialog.getByRole("button", {
    name: "Discard draft",
    exact: true,
  });
  await expect(discard).toBeVisible();
  await discard.click();
  await dialog.getByRole("button", { name: "Keep draft" }).click();
  await expect(dialog.getByText("broken-book.json")).toBeVisible();
  await discard.click();
  await dialog.getByRole("button", { name: "Discard draft and close" }).click();
  await expect(dialog).toHaveCount(0);
  await open.click();
  await dialog.getByLabel("Audiobook", { exact: true }).setInputFiles({
    name: "chapter.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from("fixture"),
  });
  await expect(dialog.getByText("broken-book.json")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Transcribe and preview" }),
  ).toBeVisible();
});

test(
  "generated transcript stays local " + "until reviewed and explicitly saved",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    const moduleUrl =
      "/@fs" +
      new URL(
        "../../../packages/ui/src/lib/readingImportMedia.ts",
        import.meta.url,
      ).pathname;
    await page.evaluate(async (url) => {
      const module = await import(/* @vite-ignore */ url);
      module.configureReadingTranscription({
        models: [{ id: "fixture", label: "Fixture only" }],
        description: "Isolated fixture",
        transcribe: async () => ({
          id: crypto.randomUUID(),
          lang: "ja",
          title: "Transcript",
          author: "",
          sentences: [{ text: "雨です。", startMs: 0, endMs: 1000 }],
        }),
      });
    }, moduleUrl);
    await page.getByRole("button", { name: "＋ Add a book" }).click();
    await page
      .locator("input[type=file]")
      .nth(1)
      .setInputFiles({
        name: "Transcript.wav",
        mimeType: "audio/wav",
        buffer: Buffer.from("fixture"),
      });
    await page.getByRole("button", { name: "Transcribe and preview" }).click();
    await expect(
      page.getByRole("heading", { name: "Review transcript" }),
    ).toBeVisible();
    const remote = () =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem("savi.qa.reading.remote") ?? "[]").some(
          (r: any) => r.document.title === "Transcript",
        ),
      );
    expect(await remote()).toBe(false);
    await page.getByLabel("Passage 1 · 0.0s").fill("晴れです。");
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "＋ Add a book" }).click();
    await expect(page.getByLabel("Passage 1 · 0.0s")).toHaveValue("晴れです。");
    await page
      .getByRole("button", { name: "Save reviewed transcript" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Transcript", exact: true }),
    ).toBeVisible();
    const book = page.getByRole("article", { name: "Book text" });
    await expect
      .poll(() =>
        book.evaluate((article) => {
          const copy = article.cloneNode(true) as HTMLElement;
          copy.querySelectorAll("rt").forEach((reading) => reading.remove());
          return copy.textContent;
        }),
      )
      .toContain("晴れです。");
    expect(await remote()).toBe(true);
  },
);
