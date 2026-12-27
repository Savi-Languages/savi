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
  await page.goto("/qa/?surface=menu&discover");
  await page
    .getByRole("button", { name: /Antihero/ })
    .first()
    .click();
  await page.getByRole("button", { name: /S01E02/ }).click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "Generate cards" }).click();
  await expect(panel.getByText("Added to review")).toBeVisible();
  const words = await panel.locator('strong[lang="ja"]').allTextContents();
  expect(words.length).toBeGreaterThan(0);
  expect(words.length).toBeLessThanOrEqual(10);
  expect(words).not.toContain("信用");
  expect(words).not.toContain("秩序");
  const saved = await page
    .locator("body")
    .getAttribute("data-saved-suggestions");
  const records = JSON.parse(saved!);
  expect(records).toHaveLength(words.length);
  for (const [index, word] of words.entries()) {
    expect(records[index]).toMatchObject({
      episodeId: "sample-ep2",
      focus: word,
      lineStartMs: word === "弁護士" ? 852000 : 852600,
      kind: "bookmark",
    });
  }
});
