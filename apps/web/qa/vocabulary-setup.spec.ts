import { expect, test } from "@playwright/test";

test("preview deduplicates imports and only saves checked targets", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu");
  await page.getByText("Starting vocabulary").click();
  await page.getByText("Import known words").click();
  await page.getByLabel("Import words").setInputFiles({
    name: "known.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("今日\n試練\n試練\n本望\n[sound:p.mp3]\n"),
  });
  const save = page.getByRole("button", { name: /known on my account/ });
  await expect(save).toHaveText("Mark 2 known on my account");
  await page.getByRole("button", { name: "本望" }).click();
  await expect(page.locator("body")).not.toHaveAttribute("data-confirmed-word");
  await expect(save).toHaveText("Mark 1 known on my account");
  await save.click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-confirmed-word",
    "試練",
  );
  await page.getByRole("button", { name: "Quick check" }).click();
  await expect(save).toBeDisabled();
});

test("recording suggestions use one episode with its own audio timing", async ({
  page,
}) => {
  await page.goto("/qa/?discover");
  await page.getByText("Find words in a recording").click();
  const pick = page.getByLabel("Recording for word suggestions");
  await expect(pick).toBeVisible();
  await pick.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Suggest words" }).click();
  const panel = page.getByRole("dialog", { name: "From a recording" });
  await expect(panel.locator('p[lang="ja"].text-lg').first()).toBeVisible();
  const words = await panel.locator('p[lang="ja"].text-lg').allTextContents();
  expect(words.length).toBeLessThanOrEqual(10);
  expect(words).not.toContain("信用");
  expect(words).not.toContain("秩序");
  await panel.getByRole("button", { name: "Save for review" }).first().click();
  await expect(panel.getByText(/saved for episode review/)).toBeVisible();
  const saved = await page
    .locator("body")
    .getAttribute("data-saved-suggestion");
  expect(JSON.parse(saved!)).toMatchObject({
    episodeId: "sample-ep2",
    lineStartMs: 852000,
    kind: "bookmark",
  });
});
