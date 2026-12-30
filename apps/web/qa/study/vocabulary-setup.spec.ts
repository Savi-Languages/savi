import { expect, test } from "@playwright/test";

test("keyboard selection survives paging in both themes", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/?surface=menu");
  await page.getByText("Starting vocabulary").click();
  await page.getByText("Import known words").click();
  const long = "長".repeat(32);
  const words = Array.from({ length: 30 }, (_, i) =>
    String.fromCharCode(0x4e00 + i),
  );
  await page.getByLabel("Import words").setInputFiles({
    name: "multiple.txt",
    mimeType: "text/plain",
    buffer: Buffer.from([...words, long].join("\n")),
  });
  const dialog = page.getByRole("dialog", { name: "Starting vocabulary" });
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const save = dialog.getByRole("button", { name: /known on my account/ });
  await expect(save).toHaveText("Mark 31 known on my account");
  await button("Clear all").press("Enter");
  await button(words[0]).press("Enter");
  await button("Next").press("Enter");
  await button(long).press("Enter");
  await expect(save).toHaveText("Mark 2 known on my account");
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    await button(long).scrollIntoViewIfNeeded();
    for (const element of [
      button(long),
      dialog.locator(".reading-dialog-body"),
    ])
      expect(
        await element.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: info.outputPath("words-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await button("Previous").press("Enter");
  await expect(button(words[0])).toHaveAttribute("aria-pressed", "true");
  await button(words[0]).press("Enter");
  await expect(save).toHaveText("Mark 1 known on my account");
  await save.press("Enter");
  await expect(page.locator("body")).toHaveAttribute(
    "data-confirmed-word",
    long,
  );
});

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
  const aligned = await save.evaluate((button) => {
    const fieldset = button.closest("fieldset")!.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    return rect.left >= fieldset.left && rect.right <= fieldset.right;
  });
  expect(aligned).toBe(true);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "試練" }).click();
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

test("Settings previews and cancels repeat imports without saving", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html?shows&library&vocabulary");
  const more = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: /More/ });
  const settings = page
    .getByRole("button", { name: "Settings", exact: true })
    .first();
  await more.or(settings).first().waitFor();
  if (await more.isVisible()) await more.click();
  await page
    .getByRole("button", { name: "Settings", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Study and vocabulary" }).click();
  const file = {
    name: "local.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("学校\n時間\n時間\n猫\n[sound:test.mp3]"),
  };
  for (const attempt of [1, 2]) {
    await page.getByRole("button", { name: /Import from Anki/ }).click();
    await page.getByLabel("Choose Anki file").setInputFiles(file);
    const region = page.getByRole("region", { name: "Import preview" });
    await expect(region).toContainText("New targets · 2");
    await expect(region).toContainText("Already known · 1");
    await expect(region).toContainText("Duplicate targets · 1");
    await expect(region).toContainText("Unsupported or ineligible lines · 1");
    await region.scrollIntoViewIfNeeded();
    if (attempt === 1)
      await page.screenshot({
        path: info.outputPath("import.png"),
        animations: "disabled",
      });
    await page.keyboard.press("Escape");
    await expect(region).toHaveCount(0);
  }
});
