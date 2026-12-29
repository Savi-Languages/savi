import { expect, test } from "@playwright/test";

const url = "/qa/?surface=menu&flashcardLibrary&decisions";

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
