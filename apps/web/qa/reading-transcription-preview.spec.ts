import { test, expect } from "@playwright/test";
import path from "node:path";
test(
  "generated transcript stays local " + "until reviewed and explicitly saved",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    const moduleUrl =
      "/@fs/" +
      path
        .resolve("../../packages/ui/src/lib/readingImportMedia.ts")
        .replaceAll("\\", "/")
        .replace(/^\/+/, "");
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
    await expect(
      page.getByRole("article", { name: "Book text" }),
    ).toContainText("晴れです。");
    expect(await remote()).toBe(true);
  },
);
