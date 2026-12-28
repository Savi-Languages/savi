import { test, expect } from "@playwright/test";
test(
  "recorded audio has a separate resumable draft without overwriting " +
    "file import",
  async ({ page }) => {
    await page.goto("/qa/capture-import.html");
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Transcribe and preview" }).click();
    await page.getByLabel("Passage 1 · 0.0s").fill("晴れです。");
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open file import" }).click();
    await expect(
      page.getByRole("heading", { name: "Check the transcript" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(page.getByLabel("Passage 1 · 0.0s")).toHaveValue("晴れです。");
  },
);
