import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastListen&coastHome" +
      "&searchItems&coastSaved&savedOrigin&savedLines",
  );
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click();
});

test("long ranges keep the selected date in view", async ({ page }) => {
  const range = page.getByRole("combobox", { name: "Time range" });
  const days = page.locator(".timeGraph .bars button");
  await expect(days).toHaveCount(7);
  const week = page.locator(".practice-week");
  await expect(week.locator("small")).toHaveCount(7);
  await expect(week.locator('[aria-current="date"] small')).toBeVisible();
  for (const length of [30, 90, 1, 7]) {
    await range.selectOption(String(length));
    await expect(days).toHaveCount(length);
    await expect(days.last()).toHaveAttribute("aria-pressed", "true");
    await expect(days.last()).toBeInViewport({ ratio: 0.95 });
    await days.first().click();
    await expect(days.first()).toHaveAttribute("aria-pressed", "true");
  }
});

test("word filters, recall and estimates fit a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Vocabulary");
  await click("Browse all words");
  const controls = page.locator(".words-controls");
  const count = page.getByRole("heading", { name: /\d+ words/ });
  await expect(count).toBeVisible();
  const bounds = await controls.boundingBox();
  expect((await count.boundingBox())!.y).toBeGreaterThanOrEqual(
    bounds!.y + bounds!.height,
  );
  for (const filter of await controls.getByRole("button").all()) {
    expect((await filter.boundingBox())!.width).toBeGreaterThan(110);
  }
  const field = page.getByRole("searchbox");
  await field.fill("鏡");
  await expect(page.getByText("1 word", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /鏡/ }).click();
  const word = page.getByRole("dialog", { name: "Word progress" });
  await expect(word.getByText("mirror", { exact: true })).toBeVisible();
  await expect(word.getByText("Encounters")).toHaveCount(1);
  const estimates = word.getByRole("button", { name: "Learning estimates" });
  await estimates.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Learning estimates" });
  await expect(detail.getByText(/Stability/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(estimates).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("鏡");
});

test("Saved combines search with categories and clears stale filters", async ({
  page,
}) => {
  await page
    .getByRole("navigation", { name: "Stats sections" })
    .getByRole("button", { name: "Saved" })
    .click();
  const search = page.getByRole("searchbox");
  // Saved also matches the shared sentence containing 鏡.
  await search.fill("mirror");
  await expect(page.getByText("1 word", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Passages" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByText("2 saved passages")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Saved lines" }),
  ).toBeVisible();
  const line = page.locator('.saved-entry[data-kind="Passages"]');
  const review = page.getByRole("button", {
    name: "Review saved words by episode",
  });
  await expect(line).toBeVisible();
  const row = await line.boundingBox();
  expect((await review.boundingBox())!.y).toBeGreaterThanOrEqual(
    row!.y + row!.height,
  );
  await search.fill("absent title");
  await expect(line).toHaveCount(0);
  await expect(page.getByText("No matching titles.")).toBeVisible();
  await page.getByRole("button", { name: "Words", exact: true }).click();
  await expect(page.getByText("9 words", { exact: true })).toBeVisible();
});
