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
  const graph = page.locator(".timeGraph");
  await expect(graph.locator(".plotReading")).toHaveText("<1 min");
  await expect(graph.locator(".timeFigure span")).toHaveText("<1 min / day");
  await expect(
    graph.getByRole("button", { name: /less than 1 minute/, pressed: true }),
  ).toHaveCount(1);
  await graph.getByRole("button", { name: "Show table" }).click();
  const time = graph.locator("tbody tr td:last-child");
  await expect(time.last()).toHaveText("<1");
  await expect(time.first()).toHaveText("0");
  await graph.getByRole("button", { name: "Activity details" }).click();
  const summary = page.locator(".activity-summary");
  await expect(summary.getByText("<1 min", { exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Back to Stats" }).click();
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

test("keeps queued and reading-only days separate after retry", async ({
  page,
}) => {
  const card = await stats(
    page,
    "streakDays=0&readerCalendar&pendingCalendar&recentOffline",
  );
  await expect(card).toContainText("Unavailable");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText(/waiting to sync/)).toBeVisible();
  await dialog.getByRole("button", { name: "Retry history" }).click();
  const dates = dialog.locator(".calendar-days button");
  await expect(dates).toHaveCount(28);
  await expect(dates.last()).toHaveAttribute("aria-label", /Sync pending/);
  await expect(dates.last()).toHaveAttribute("data-pending", "true");
  const today = dates.last().locator("span");
  await expect(today).toHaveCSS("outline-style", "dashed");
  await expect(today).not.toHaveCSS("box-shadow", "none");
  await expect(dates.nth(26)).toHaveAttribute("aria-label", /Reading/);
  await expect(dates.nth(25)).toHaveAttribute("aria-label", /Rest day/);
  await dates.nth(26).click();
  await expect(today).toHaveCSS("outline-style", "dashed");
  await expect(dates.nth(26).locator("span")).toHaveCSS(
    "outline-style",
    "solid",
  );
  await expect(dialog.getByText("12 word encounters")).toBeVisible();
  await expect(dialog.getByText("Reading · No measured time")).toBeVisible();
  await expect(dialog.getByText("0 days", { exact: true })).toHaveCount(2);
  await dialog.getByText("Show date list").click();
  const rows = dialog.getByRole("list").getByRole("button");
  await expect(rows.nth(0)).toContainText("Sync pending");
  await expect(rows.nth(1)).toContainText("12 word encounters");
  await expect(rows.nth(2)).toContainText("Rest day");
});

test("all 90 labels match the date list through touch and keys", async ({
  page,
}, info) => {
  const card = await stats(page, "streakDays=4&readerCalendar");
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  const touch = info.project.use.hasTouch;
  await expect(card).toContainText("4 days");
  if (touch) await card.tap();
  else await card.press("Enter");
  const dates = dialog.locator(".calendar-days button");
  const earlier = dialog.getByRole("button", { name: "Earlier dates" });
  await expect(dialog.getByText(/Updating history/)).toHaveCount(0);
  const labels: string[] = [];
  for (const count of [28, 28, 28, 6]) {
    await expect(dates).toHaveCount(count);
    labels.push(
      ...(
        await dates.evaluateAll((nodes) =>
          nodes.map((n) => n.getAttribute("aria-label")!),
        )
      ).reverse(),
    );
    if (count === 28) {
      const newest = await dates.last().getAttribute("aria-label");
      if (touch) await earlier.tap();
      else await earlier.press("Enter");
      await expect(dates.last()).not.toHaveAttribute("aria-label", newest!);
    }
  }
  expect(new Set(labels).size).toBe(90);
  const list = dialog.getByRole("button", { name: "Show date list" });
  if (touch) await list.tap();
  else await list.press("Enter");
  const history = dialog.getByRole("list", { name: "Last 90 days" });
  const rows = history.getByRole("button");
  await expect(rows).toHaveCount(90);
  const actual = await rows.evaluateAll((nodes) =>
    nodes.map(
      (row) => row.children[0].textContent + ", " + row.children[1].textContent,
    ),
  );
  expect(actual).toEqual(labels);
  await expect(rows.first()).toContainText("Watching <1 min");
  await expect(rows.nth(1)).toContainText("12 word encounters");
  await expect(rows.nth(4)).toContainText("Rest day");
  await rows.first().focus();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    const body = dialog.locator(".reading-dialog-body");
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("dates-" + theme + ".png"),
      animations: "disabled",
    });
  }
  if (touch) await rows.last().tap();
  else await rows.last().press("Enter");
  const selected = dialog.getByRole("button", { pressed: true });
  await expect(selected).toHaveAttribute("aria-label", labels[89]);
  await expect(selected).toBeFocused();
  await selected.press("ArrowUp");
  await expect(selected).toHaveAttribute("aria-label", labels[89]);
  await selected.press("ArrowDown");
  await expect(selected).toHaveAttribute("aria-label", labels[82]);
  await expect(selected).toBeFocused();
  await selected.press("End");
  await expect(selected).toHaveAttribute("aria-current", "date");
  await expect(selected).toBeFocused();
  await expect(dialog.getByText("Active day")).toBeVisible();
});
