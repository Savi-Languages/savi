import { expect, test } from "@playwright/test";

test("reading submits word forms without the passage", async ({ page }) => {
  await page.goto("/qa/reading.html?vocabulary");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page.locator('[data-sentence="0"]')).toBeVisible();
  const contacts = () =>
    page.evaluate(() => {
      const rows = JSON.parse(sessionStorage.getItem("qa.events") ?? "[]");
      return rows.flatMap(
        (row: { encounters?: unknown[] }) => row.encounters ?? [],
      );
    });
  await expect
    .poll(contacts, { timeout: 30000 })
    .toContainEqual(
      expect.objectContaining({ surface: "雨", source: "reader:read" }),
    );
  const body = JSON.stringify(await contacts());
  expect(body).not.toContain("雨が止んだ。");
  expect(body).not.toContain("雨上がりの散歩");
  expect(body).not.toContain("11111111-1111-4111-8111-111111111111");
});

test("placement, saving, grading and undo", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("savi.lang", "ja"));
  const url = "/qa/reading.html?shows&library&vocabulary";
  await page.goto(url);
  const review = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Review", exact: true });
  await review.click();
  await page.getByText("Starting vocabulary").click();
  await page.getByRole("button", { name: "Quick check" }).click();
  await expect(page.getByText("今日", { exact: true })).toBeVisible();
  await page.getByText("Import known words").click();
  await page.getByLabel("Import words").setInputFiles({
    name: "words.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("学校\n食事\n食事"),
  });
  const pending = page.getByRole("button", { name: "食事", exact: true });
  await expect(pending).toBeVisible();
  await expect(page.getByText("学校", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Mark 1 known on my account")).toBeVisible();
  await page.getByRole("button", { name: /Placement/ }).click();
  await expect(pending).toBeHidden();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(pending).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /Placement/ }).click();
  const box = page.getByRole("region", { name: "Japanese placement" });
  const saved = () =>
    page.evaluate(() => {
      const json = localStorage.getItem("savi.qa.reading.settings");
      return JSON.parse(json ?? "{}").saviJapanesePlacement?.value;
    });
  const words = new Set<string>();
  for (let i = 0; i < 12; i++) {
    await expect(box.getByText("Word " + (i + 1) + " of 12")).toBeVisible();
    const word = await box.locator("h3").innerText();
    expect(words.has(word)).toBe(false);
    words.add(word);
    expect(
      await box.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const viewport = page.viewportSize();
    if (!i && viewport && viewport.width <= 420 && viewport.height >= 700) {
      await box.scrollIntoViewIfNeeded();
      const rect = await box.boundingBox();
      const panel = await page
        .getByRole("dialog", { name: "Starting vocabulary" })
        .boundingBox();
      expect(rect!.y).toBeGreaterThanOrEqual(panel!.y - 1);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(
        panel!.y + panel!.height + 1,
      );
      await page.screenshot({ path: info.outputPath("placement.png") });
    }
    await box
      .getByRole("button", { name: i ? "I don’t know" : "Skip" })
      .click();
    await box
      .getByRole("button", { name: i === 11 ? "See result" : "Next word" })
      .click();
  }
  expect(await saved()).toBeUndefined();
  // Simulate a slow first fetch of the separately loaded frequency data.
  await page.route("**/studyFrequency.ts*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue();
  });
  await box.getByRole("button", { name: "Use this estimate" }).click();
  await expect(box.getByText("Placement saved.")).toBeVisible();
  await box.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start review" }).click();
  const reveal = page.getByRole("button", { name: "Show answer" });
  await reveal.click();
  await page.getByRole("button", { name: /Forgot/ }).click();
  await page.getByRole("button", { name: "Undo last rating" }).click();
  await page.getByRole("button", { name: /Remembered/ }).click();
  await reveal.click();
  await page.getByRole("button", { name: /Remembered/ }).click();
  const recall = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) =>
        k.startsWith("savi:recall:"),
      );
      return key && JSON.parse(localStorage.getItem(key)!).reading;
    });
  await expect(
    page.getByRole("heading", { name: "Session complete" }),
  ).toBeVisible();
  await expect.poll(recall).toMatchObject({
    train: { n: 1, actual: 1 },
    holdout: { n: 0, actual: 0 },
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(recall).toMatchObject({
    train: { n: 1, actual: 1 },
    holdout: { n: 1, actual: 1 },
  });
  const result = await recall();
  // Eleven unknown answers should lower the initial 70% estimate.
  expect(result.train.raw).toBeLessThan(0.7);
  await page.goto(url);
  await review.click();
  expect((await saved()).answers).toHaveLength(12);
});
