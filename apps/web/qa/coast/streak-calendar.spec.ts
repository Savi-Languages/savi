import { expect, test, type Page } from "@playwright/test";

async function stats(page: Page, query: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?shows&library&coastListen&" + query);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click();
  return page.getByRole("button", { name: /View streak calendar/ });
}

test("keeps history usable when the time graph fails", async ({ page }) => {
  const card = await stats(page, "streakDays=4&reportOffline");
  await expect(
    page.getByText("Your learning time could not be loaded."),
  ).toBeVisible();
  await expect(card).toContainText("4 days");
  await card.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByRole("button", { pressed: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Activity details" }),
  ).toBeVisible();
  await expect(card).toContainText("4 days");
});

test("one retry restores the graph and the calendar", async ({ page }) => {
  const card = await stats(page, "streakDays=4&reportOffline&recentOffline");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card).toContainText("4 days");
  await expect(card.locator(".weekDay.studied")).toHaveCount(4);
});

test("a refresh retains the synced count until retry", async ({ page }) => {
  const card = await stats(page, "streakDays=103&olderOnRefresh");
  await expect(card).toContainText("103 days");
  await page.getByRole("button", { name: "Vocabulary", exact: true }).click();
  await page.getByRole("button", { name: "Time", exact: true }).click();
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText(/Older history unavailable/)).toBeVisible();
  await expect(dialog.getByText("103 days", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Last synced streak/)).toBeVisible();
  await dialog.getByRole("button", { name: "Retry history" }).press("Enter");
  await expect(dialog.getByText(/Older history unavailable/)).toHaveCount(0);
  await expect(dialog.getByText("103 days", { exact: true })).toBeVisible();
});

test("short measured activity counts on the weekly strip", async ({ page }) => {
  const card = await stats(page, "streakDays=1");
  await expect(card).toContainText("1 day");
  await expect(card.locator(".weekDay.studied")).toHaveCount(1);
  await expect(card.locator(".weekDay.now svg")).toBeVisible();
  await card.click();
  await expect(
    page.getByRole("button", {
      name: /Today, .*Active, <1 min/,
    }),
  ).toBeVisible();
});

test("recovers older history without losing recent days", async ({ page }) => {
  const card = await stats(page, "streakDays=103&olderOffline");
  await expect(card).toContainText("90+ days");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText("At least 90 days")).toBeVisible();
  await expect(dialog.getByText(/Older history unavailable/)).toBeVisible();
  await dialog.getByRole("button", { name: "Retry history" }).click();
  await expect(dialog.getByText("103 days")).toBeVisible();
  await expect(dialog.getByText("90 days", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Older history unavailable/)).toHaveCount(0);
});

test("unavailable history is distinct from real rest", async ({ page }) => {
  const card = await stats(page, "streakDays=0&recentOffline");
  await expect(card).toContainText("Unavailable");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText("Streak history unavailable.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Rest day/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Retry history" }).click();
  await expect(dialog.getByRole("button", { name: /Rest day/ })).toHaveCount(
    28,
  );
  await expect(
    dialog.getByText("Rest day · No measured activity"),
  ).toBeVisible();
});

test("limits long history while measuring all 90 visible days", async ({
  page,
}) => {
  const card = await stats(page, "streakDays=731");
  await expect(card).toContainText("730+ days");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText("At least 730 days")).toBeVisible();
  await expect(dialog.getByText("90 days", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Retry history")).toHaveCount(0);
});
