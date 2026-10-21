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
test("Today keeps Flashcards and episode review without the removed immersion mode", async ({ page }) => {
  await openToday(page);
  await expect(page.getByRole("navigation", { name: "Other review modes" }).getByRole("button")).toHaveText(["Review by episode", "Flashcards"]);
  await page.getByRole("button", { name: "Flashcards", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Flashcards", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Back/ }).first().click();
  await expect(page.getByRole("button", { name: /Review by episode/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Keep the language close/ })).toHaveCount(0);
});
test("setup has keyboard-operable choices and remains readable with larger text", async ({ page }, info) => {
  await page.goto("/qa/today.html");
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await expect(page.getByText("2 prompts in this batch")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Other review modes" }).getByRole("button")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("today-setup.png"), fullPage: true });
  await expect(page.getByRole("group", { name: "Practice" })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Producing words" })).toHaveCount(0);
  await page.getByRole("radio", { name: "20", exact: true }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("radio", { name: "10", exact: true })).toBeChecked();
  await expect(page.getByText("2 prompts in this batch")).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 20px; }" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Start review" })).toBeEnabled();
  await page.screenshot({ path: info.outputPath("today-setup-large-text.png"), fullPage: true });
});

test("show selection exposes its complete ordered episode catalog and filters the batch", async ({ page }, info) => {
  await page.goto("/qa/today.html?catalog");
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  const show = page.getByRole("combobox", { name: "Show", exact: true });
  const episode = page.getByRole("combobox", { name: "Episode", exact: true });
  await expect(show).toBeEnabled();
  await expect(episode).toBeDisabled();
  await expect(show.locator("option")).toHaveText(["All shows and sources", "Another show with a very long name for narrow screens", "Synthetic show"]);
  await show.selectOption("show-a");
  await expect(episode.locator("option")).toHaveText(["All episodes in this show", "S01E01", "S01E02", "S01E10"]);
  await expect(page.getByText("1 prompt in this batch")).toBeVisible();
  await episode.selectOption({ label: "S01E10" });
  await expect(page.getByText("No matching review cards in this batch.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start review" })).toBeDisabled();
  await page.getByRole("radio", { name: "10", exact: true }).check();
  await expect(show).toBeEnabled();
  await expect(show).toHaveValue("show-a");
  await expect(episode).toHaveValue('["show-a",1,10]');
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(episode).toBeEnabled();
  await expect(episode).toHaveValue('["show-a",1,10]');
  await show.selectOption("show-b");
  await expect(episode).toHaveValue("");
  await expect(episode.locator("option")).toHaveText(["All episodes in this show", "S01E01"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("today-show-episode.png"), fullPage: true });
  await show.selectOption("show-a");
  await episode.selectOption({ label: "S01E02" });
  await page.getByRole("button", { name: "Start review" }).click();
  await expect(page.getByText("Prompt 1 of 1 · 0 reviewed")).toBeVisible();
  const calls = await page.evaluate(() => (window as any).todayQaCalls);
  expect(calls.some((c: any) => c.method === "PUT" || c.path === "/v2/review/rate")).toBe(false);
});


test("Today supports word lookup, highlighted readings, saved display choices and explicit AI retry", async ({ page }, info) => {
  await openToday(page, "?failAI");
  const settings = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Card display$/ }) });
  await expect(settings).not.toHaveAttribute("open");
  await settings.locator("summary").click();
  await page.getByRole("checkbox", { name: "Original sentence hint", exact: true }).check();
  await expect(page.getByRole("region", { name: "Original sentence hint" })).toContainText("もう帰らなきゃ。");
  await expect(page.getByRole("button", { name: "Look up 帰ら" })).toHaveCount(0);
  await settings.locator("summary").click();
  await page.getByRole("button", { name: "Show answer" }).click();
  const target = page.getByRole("button", { name: "Look up 帰ら" });
  await expect(target).toHaveClass(/review-word-target/);
  await target.click();
  await expect(page.getByRole("heading", { name: "Kanji breakdown" })).toBeVisible();
  await expect(page.getByText("homecoming", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Kanji breakdown" })).toContainText("broom · cloth");
  await page.getByText("More details", { exact: true }).click();
  const reading = page.getByRole("region", { name: "Sentence reading" });
  await expect(reading.locator("ruby rt")).toHaveText("かえ");
  await expect(reading.locator(".text-accent ruby")).toHaveCount(1);
  const before = await page.evaluate(() => (window as any).todayQaCalls.filter((c: any) => c.path === "/v2/review/card"));
  expect(before.every((c: any) => c.body.enrich === false)).toBe(true);
  await page.getByRole("button", { name: "Generate explanation with AI" }).click();
  await expect(page.getByRole("alert")).toContainText("dictionary details are still available");
  await page.getByRole("button", { name: "Retry AI explanation" }).click();
  await expect(page.getByRole("region", { name: "In-context explanation" })).toContainText("time to go home");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("today-interactive-details.png"), fullPage: true });
  await settings.locator("summary").click();
  await page.getByRole("checkbox", { name: "Word reading", exact: true }).uncheck();
  await expect(page.getByRole("region", { name: "Word reading" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("today-display-options.png"), fullPage: true });
  await page.reload();
  await page.getByRole("button", { name: /Today · Preview/ }).click();
  await page.getByRole("button", { name: "Start review" }).click();
  await page.getByText("Card display", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Original sentence hint", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Word reading", exact: true })).not.toBeChecked();
});
