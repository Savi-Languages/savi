import { test, expect } from "@playwright/test";
test(
  "resumes a rejected alignment after reload without replacing files or " +
    "duplicating the job",
  async ({ page }) => {
    await page.goto("/qa/reading.html?alignmentRecovery");
    await page
      .getByRole("button", { name: "＋ Add a book", exact: true })
      .click();
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles({
        name: "Recoverable import.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("雨が止みました。"),
      });
    await page.getByLabel("Audiobook", { exact: true }).setInputFiles({
      name: "Saved audio.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from([1, 2]),
    });
    await page.getByLabel("Align audio to this text on my computer").check();
    await page
      .getByRole("button", { name: "Add to my library", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "Another audiobook is still aligning",
    );
    await page.reload();
    await page
      .getByRole("button", { name: "＋ Add a book", exact: true })
      .click();
    await expect(
      page.getByText("Saved audio.wav", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Resume import", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Back to reading library",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Back to reading library", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: /Recoverable import/ }),
    ).toHaveCount(1);
    const ids = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("savi.qa.alignment-starts")!),
    );
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  },
);
