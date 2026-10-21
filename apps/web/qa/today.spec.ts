import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" ? route.continue() : route.abort();
  });
});
async function openToday(page: import("@playwright/test").Page, query = "") {
  await page.goto(`/qa/today.html${query}`);
  await expect(page.getByRole("button", { name: /Flashcards/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Review by episode/ })).toBeVisible();
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await expect(page.getByText("2 prompts in this batch")).toBeVisible();
  await page.getByRole("button", { name: "Start review" }).click();
}
test("shared cards reveal optional details, preserve owner writes, and fit the viewport", async ({ page }, info) => {
  await openToday(page);
  await expect(page.getByText("to go home; to return", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByText("More details", { exact: true }).click();
  await expect(page.getByText("かえる", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("today-shared-card.png"), fullPage: true });
  await page.getByRole("button", { name: "Good", exact: true }).click();
  await expect(page.getByText("秩序", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: "Good", exact: true }).click();
  await expect(page.getByText("Session complete", { exact: true })).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { todayQaCalls: { path: string; body: Record<string, unknown> }[] }).todayQaCalls);
  const grade = calls.find(c => c.path === "/v2/watch-review/qa-moment")!;
  expect(grade.body.rating).toBe("good");
  expect(grade.body.actionId).toBeTruthy();
  expect(calls.filter(c => c.path === "/v2/review/card").every(c => c.body.enrich === false)).toBe(true);
  expect(calls.some(c => /anki/i.test(c.path))).toBe(false);
});
test("a lost episode reply locks the card and retries the same action", async ({ page }) => {
  await openToday(page, "?lostReply");
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: "Good", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry saving grade" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove from review" })).toBeDisabled();
  await page.getByRole("button", { name: "Retry saving grade" }).click();
  await expect(page.getByText("秩序", { exact: true })).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { todayQaCalls: { path: string; body: unknown }[] }).todayQaCalls);
  const grades = calls.filter(c => c.path === "/v2/watch-review/qa-moment");
  expect(grades).toHaveLength(2);
  expect(grades[0].body).toEqual(grades[1].body);
});
test("unavailable listening audio never exposes the answer or records a grade", async ({ page }) => {
  await openToday(page, "?listening");
  await expect(page.getByRole("button", { name: "Show answer" })).toBeDisabled();
  await expect(page.getByText("帰る", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Play original audio" }).click();
  await expect(page.getByText("Original audio is unavailable. Try again or finish this session.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show answer" })).toBeDisabled();
  await page.getByRole("button", { name: "Finish session" }).click();
  const calls = await page.evaluate(() => (window as unknown as { todayQaCalls: { method: string }[] }).todayQaCalls);
  expect(calls.some(c => c.method === "PUT")).toBe(false);
});

test("removed words stay out of a reopened Today batch without recording grades", async ({ page }) => {
  await openToday(page);
  await page.getByRole("button", { name: "Remove from review" }).click();
  await expect(page.getByText("秩序", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove from review" }).click();
  await expect(page.getByText("0 reviewed · 2 removed")).toBeVisible();
  await page.getByRole("button", { name: "Back to Review" }).click();
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await expect(page.getByText("No prompts available for this selection.")).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { todayQaCalls: { path: string; body: Record<string, unknown> }[] }).todayQaCalls);
  expect(calls.some(c => c.path === "/v2/review/rate")).toBe(false);
  expect(calls.filter(c => c.path === "/v2/watch-review/qa-moment").every(c => c.body.rating === "already_known")).toBe(true);
});
test("Today keeps direct access to all three original review modes", async ({ page }) => {
  await openToday(page);
  await expect(page.getByRole("navigation", { name: "Other review modes" }).getByRole("button", { name: "Keep the language close" })).toBeVisible();
  await page.getByRole("button", { name: "Flashcards", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Flashcards", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Back/ }).first().click();
  await expect(page.getByRole("button", { name: /Review by episode/ })).toBeVisible();
});
test("setup has keyboard-operable choices and remains readable with larger text", async ({ page }, info) => {
  await page.goto("/qa/today.html");
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await expect(page.getByText("2 prompts in this batch")).toBeVisible();
  await page.screenshot({ path: info.outputPath("today-setup.png"), fullPage: true });
  await page.getByRole("radio", { name: "Understanding" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Producing words" })).toBeChecked();
  await expect(page.getByText("1 prompt in this batch")).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 20px; }" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Start review" })).toBeEnabled();
  await page.screenshot({ path: info.outputPath("today-setup-large-text.png"), fullPage: true });
});
