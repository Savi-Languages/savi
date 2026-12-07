import { expect, test, type Page } from "@playwright/test";

async function chooseCapture(page: Page, params = "") {
  await page.goto(
    "/qa/reading.html?shows&wordDialog=episode" + "&captureSelection" + params,
  );
  await page.getByRole("button", { name: "Player settings" }).click();
  await page.getByRole("button", { name: "Choose capture" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(3);
}

test("a failed rebuild retains the order and retries in place", async ({
  page,
}) => {
  await chooseCapture(page, "&failRebuildOnce");
  const rows = page.getByRole("listitem");
  const save = page.getByRole("button", { name: "Rebuild episode" });
  const previews = page.locator("audio.take-audio");
  await page.getByRole("button", { name: "Preview capture 1" }).click();
  await expect
    .poll(() =>
      previews.nth(0).evaluate((el) => (el as HTMLAudioElement).paused),
    )
    .toBe(false);
  await page.getByRole("button", { name: "Preview capture 2" }).click();
  await expect
    .poll(() =>
      previews.evaluateAll((nodes) =>
        nodes.map((el) => (el as HTMLAudioElement).paused),
      ),
    )
    .toEqual([true, false, true]);
  await expect(page.locator(".take-audio:visible")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Close preview of capture 2" })
    .click();
  await expect(page.locator(".take-audio:visible")).toHaveCount(0);
  await expect(save).toHaveCount(0);
  await page.getByRole("button", { name: "Move capture 2 up" }).click();
  await expect(rows.first()).toContainText("Capture 2");
  await save.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(rows).toHaveCount(3);
  await page.getByRole("button", { name: "Refresh captures" }).click();
  await expect(rows.first()).toContainText("Capture 2");
  await save.click();
  await expect(page.getByRole("status")).toContainText("Rebuilt with 2 lines");
  await expect(save).toHaveCount(0);
  await expect(rows.first()).toContainText("Capture 2");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Player settings" }),
  ).toBeVisible();
});

test("removal keeps edits and protects the last enabled capture", async ({
  page,
}) => {
  await chooseCapture(page);
  await page.getByRole("button", { name: "Move capture 2 up" }).click();
  const remove = page.getByRole("button", { name: "Remove capture 3" });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Remove capture?" });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(remove).toBeFocused();
  await expect(page.getByRole("listitem")).toHaveCount(3);
  await remove.click();
  await dialog
    .getByRole("button", { name: "Remove capture", exact: true })
    .click();
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("listitem").first()).toContainText("Capture 2");
  const one = page.getByRole("checkbox", { name: "Use capture 1" });
  const two = page.getByRole("checkbox", { name: "Use capture 2" });
  await one.uncheck();
  await two.uncheck();
  const save = page.getByRole("button", { name: "Rebuild episode" });
  await expect(save).toBeDisabled();
  await two.check();
  await save.click();
  await expect(
    page.getByRole("button", { name: "Remove capture 2" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
});
