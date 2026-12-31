import { expect, test } from "@playwright/test";

const url = "/qa/?surface=menu&flashcardLibrary&decisions";

test("undo one subtitle mark from a fresh session", async ({ page }, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "desktop",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/?surface=menu&flashcardLibrary&knownSubtitle");
  const open = async () => {
    for (const name of [
      "Review options",
      "Words from subtitles",
      "Words marked known",
    ])
      await page.getByRole("button", { name, exact: true }).click();
    return page.getByRole("dialog", { name: "Words marked known" });
  };
  const list = await open();
  const marks = list.getByRole("article");
  await expect(marks).toHaveCount(3);
  await page.screenshot({ path: info.outputPath("known-list.png") });
  await list.getByRole("searchbox").fill("sea");
  await expect(marks).toHaveCount(3);
  await list.getByRole("searchbox").fill("散歩");
  await expect(marks).toHaveCount(1);
  await list.getByRole("searchbox").clear();
  await marks
    .filter({ hasText: "0:18" })
    .getByRole("button", { name: "Undo Known" })
    .press("Enter");
  await expect(list.getByRole("status")).toContainText("Another occurrence");
  await expect(marks).toHaveCount(2);
  await page.reload();
  const reopened = await open();
  await expect(reopened.getByRole("article")).toHaveCount(2);
  await expect(reopened).not.toContainText("0:18");
  await expect(reopened).toContainText("0:30");
});

test("subtitle options persist writes and undo failed changes", async ({
  page,
}) => {
  await page.goto(url + "&rejectAdmit");
  const open = page.getByRole("button", { name: "Review options" });
  await open.click();
  await page.getByRole("button", { name: "Words from subtitles" }).click();
  const limit = page.getByLabel("New hover items per day");
  await limit.selectOption("5");
  await page.getByRole("switch", { name: "Add strong suggestions" }).click();
  await expect(page.getByRole("alert")).toContainText("Change not saved");
  await expect(
    page.getByRole("switch", { name: "Add strong suggestions" }),
  ).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await open.click();
  await page.getByRole("button", { name: "Words from subtitles" }).click();
  await expect(limit).toHaveValue("5");
});

test("inspect evidence without admitting a word", async ({ page }, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    ["desktop", "iphone-webkit", "tablet"].includes(info.project.name),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const name of [
    "Review options",
    "Words from subtitles",
    "AI activity and decisions",
  ]) {
    await button(name).first().click();
  }
  const list = page.getByRole("dialog", { name: "Subtitle decisions" });
  const choose = (name: string) =>
    list.getByRole("button", { name, exact: true });
  await choose("Dismissed").click();
  await expect(list.getByText("No matching subtitle decisions.")).toBeVisible();
  await choose("Accepted").click();
  const inspect = choose("Why this word?");
  await inspect.press("Enter");
  const detail = page.getByRole("dialog", { name: "Why this word?" });
  await expect(detail.getByText("海辺の手紙")).toBeVisible();
  await expect(detail.getByText(/Reflections on a quiet/)).toBeVisible();
  await expect(detail.getByText(/2026/)).toBeVisible();
  await expect(detail.locator("dd").filter({ hasText: /^0$/ })).toHaveCount(2);
  await expect(detail.getByRole("button", { name: "Accept" })).toHaveCount(0);
  const fits = await detail
    .locator("dl")
    .evaluate((dl) => dl.scrollWidth <= dl.clientWidth + 1);
  expect(fits).toBe(true);
  await page.screenshot({ path: info.outputPath("review-subtitle.png") });
  await detail.locator("dl").evaluate((node) => {
    node.scrollIntoView({ block: "start", behavior: "instant" });
  });
  await expect(detail.getByText("Episode", { exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("review-evidence.png") });
  const last = detail.getByText("Soak vocabulary", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(inspect).toBeFocused();
  await expect(choose("Accepted")).toHaveAttribute("aria-pressed", "true");
  await choose("Pending").click();
  await expect(list.locator("article")).toHaveCount(1);
  await expect(list.locator("article strong")).toHaveText("潮");
  await expect(choose("Accept")).toBeVisible();
});

for (const rating of ["Accept", "Dismiss"]) {
  test(
    rating + " a candidate from its evidence and verify its status",
    async ({ page }) => {
      await page.goto(url);
      const click = (name: string) =>
        page.getByRole("button", { name, exact: true }).first().click();
      await click("Review options");
      await click("Words from subtitles");
      await click("AI activity and decisions");
      await expect(page.getByText("Hovers · 3/day")).toBeVisible();
      await expect(page.getByText("Extra · 0 / 10")).toBeVisible();
      await click("Pending");
      await click("Show translation");
      await expect(page.getByText("Full sentence in context.")).toBeVisible();
      await click("Why this word?");
      const detail = page.getByRole("dialog", { name: "Why this word?" });
      await expect(detail.getByText("00:26")).toBeVisible();
      await detail.getByRole("button", { name: rating }).click();
      await expect(detail).toHaveCount(0);
      await expect(
        page.getByText("No matching subtitle decisions."),
      ).toBeVisible();
      await click(rating === "Accept" ? "Accepted" : "Dismissed");
      await expect(
        page.locator(".decisions article strong").filter({ hasText: "潮" }),
      ).toBeVisible();
    },
  );
}

test("a follow-up uses the card reading and keeps its source", async ({
  page,
}) => {
  await page.goto("/qa/");
  await page.getByRole("button", { name: "Antihero", exact: true }).click();
  await page
    .getByRole("button", { name: /Review Antihero/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Show answer", exact: true }).click();
  const trigger = page.getByRole("button", { name: "Card details" });
  await trigger.click();
  const details = page.getByRole("dialog", { name: "Card details" });
  await expect(details).toContainText("信用");
  await expect(
    details.getByRole("button", { name: "Play word" }),
  ).toBeVisible();
  const ask = details.getByRole("button", { name: "Ask a follow-up" });
  await expect(ask).toBeInViewport();
  const settings = details.getByRole("button", {
    name: "Card display settings",
  });
  await settings.click();
  const options = page.getByRole("dialog", { name: "Card display settings" });
  await expect(options.getByText("Pitch accent")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(options).toHaveCount(0);
  await expect(settings).toBeFocused();
  await ask.click();
  const sheet = page.getByRole("dialog", { name: "Ask a follow-up" });
  await sheet.getByRole("button", { name: "How do I read it?" }).click();
  await expect(sheet.getByRole("log")).toContainText("いちじるしい");
  await expect(sheet).toContainText("信用");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(details).toBeVisible();
  await expect(ask).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
