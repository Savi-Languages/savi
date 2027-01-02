import { expect, test, type Page } from "@playwright/test";

async function openMore(page: Page) {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastDevice&coastDrive",
  );
  const nav = page.getByRole("navigation", { name: "Main" });
  const main = page.getByRole("main");
  const mobile = nav.getByRole("button", { name: /More/ });
  const desktop = nav.getByRole("button", { name: "Settings", exact: true });
  await mobile.or(desktop).first().waitFor();
  if (await mobile.isVisible()) {
    await mobile.click();
  } else {
    await desktop.click();
    await main.getByRole("button", { name: "Back", exact: true }).click();
  }
  await expect(main.getByRole("heading", { name: "More" })).toBeVisible();
  return main;
}

test("shared pages return to the launcher, including Library", async ({
  page,
}) => {
  const main = await openMore(page);
  const press = (name: string) =>
    main.getByRole("button", { name, exact: true }).click();
  const more = main.getByRole("heading", { name: "More" });
  await press("Downloads");
  await expect(page).toHaveURL(/\/reading\/downloads$/);
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.locator('[aria-current="page"]')).toHaveAccessibleName(
    /More|Settings/,
  );
  await press("Back to More");
  await expect(more).toBeVisible();
  await press("Import");
  await page.getByRole("button", { name: /Get audio from Drive/ }).click();
  await expect(page).toHaveURL(/\/settings\/drive$/);
  await press("Back to More");
  await expect(more).toBeVisible();
  await press("Settings");
  await press("Account");
  await page.getByRole("button", { name: "Check progress" }).click();
  const progress = page.getByRole("dialog", { name: "Account progress" });
  await progress.getByRole("button", { name: "Downloads" }).click();
  await expect(nav.locator('[aria-current="page"]')).toHaveAccessibleName(
    /More|Settings/,
  );
  await press("Back to Settings");
  await press("Back to More");
  await expect(more).toBeVisible();
  await press("Practice");
  await press("Back to More");
  await expect(more).toBeVisible();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Library" })
    .click();
  const origin = page.url();
  await press("Downloads");
  await press("Back to Library");
  await expect(page).toHaveURL(origin);
});

test("More and Settings search recover on compact screens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const main = await openMore(page);
  await main.getByRole("button", { name: "Search More" }).click();
  const field = main.locator("input");
  await expect(field).toBeFocused();
  await field.fill("audio");
  await expect(main.getByRole("button", { name: "Import" })).toBeVisible();
  await page.keyboard.press("Escape");
  const toggle = main.getByRole("button", { name: "Search More" });
  await expect(toggle).toBeFocused();
  await toggle.click();
  await field.fill("no matching item");
  await expect(main.getByText("No matches")).toBeVisible();
  await field.fill(" settings ");
  await main.getByRole("button", { name: "Settings", exact: true }).click();
  const preferences = main.getByRole("searchbox");
  await preferences.fill("nonexistent preference");
  const reset = main.getByRole("button", { name: "Clear search" });
  await reset.focus();
  await page.keyboard.press("Enter");
  await expect(preferences).toHaveValue("");
  await expect(preferences).toBeFocused();
  await preferences.fill("gloss");
  await expect(reset).toBeHidden();
  await main.getByRole("button", { name: "Playback and subtitles" }).click();
  const dialog = page.getByRole("dialog", { name: "Playback and subtitles" });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(preferences).toHaveValue("gloss");
});

test("book import keeps the storage note compact and returns to Add", async ({
  page,
}) => {
  const main = await openMore(page);
  await main.getByRole("button", { name: "Import" }).click();
  await page.getByRole("button", { name: /Add a book/ }).click();
  const note = page.getByLabel("Storage and sync");
  await expect(note).toBeVisible();
  expect((await note.boundingBox())!.height).toBeLessThan(180);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add to Soak" })).toBeVisible();
});
