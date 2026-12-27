import { test, expect } from "@playwright/test";

test("Coast settings preserve language and open each section", async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 892 });
  await page.goto("/qa/reading.html?shows&library");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: /More/ }).click();
  await page
    .getByRole("button", { name: "Settings", exact: true })
    .first()
    .click();
  const root = page.locator(".settings-page");
  const find = root.getByRole("searchbox");
  await find.fill("gloss");
  await expect(
    root.getByRole("button", { name: "Playback and subtitles" }),
  ).toBeVisible();
  await expect(root.getByRole("button", { name: "AI providers" })).toBeHidden();
  await find.fill("");
  await root.getByRole("button", { name: /Learning language/ }).click();
  const languages = page.getByRole("dialog", { name: "Learning language" });
  const japanese = languages.getByRole("button", { name: /Japanese/ });
  await expect(japanese).toHaveAttribute("aria-pressed", "true");
  const box = await japanese.boundingBox();
  expect(box?.x).toBeCloseTo(24, 0);
  expect(Math.abs((box?.width ?? 0) - 364)).toBeLessThan(2);
  await japanese.click();
  for (const name of [
    "Playback and subtitles",
    "Reader appearance",
    "Study and vocabulary",
    "Situation practice",
    "Review settings",
    "Progress sync",
    "Privacy and sync",
    "Google Drive audio",
    "Recommendations",
    "Import viewing history",
    "Practice apps",
    "AI providers",
    "Subtitle keys",
  ]) {
    const button = root.getByRole("button", { name, exact: true });
    await button.click();
    const dialog = page.getByRole("dialog", { name, exact: true });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("heading", { name, exact: true }).first(),
    ).toBeVisible();
    expect(
      await dialog.evaluate((d) => d.scrollWidth - d.clientWidth),
    ).toBeLessThan(2);
    if (name === "Reader appearance") {
      await dialog.getByLabel("Reading text size").selectOption("22");
      await expect(dialog.locator(".type-sample")).toHaveCSS(
        "font-size",
        "22px",
      );
      await dialog.getByLabel("Line spacing").selectOption("wide");
      await expect(dialog.locator(".type-sample")).toHaveCSS(
        "line-height",
        "55px",
      );
    }
    if (name === "Playback and subtitles") {
      const control = dialog.getByLabel("Word help while listening");
      await expect(control).toHaveCSS("width", "45px");
      await expect(control).toHaveCSS("height", "26px");
      await dialog.getByRole("button", { name: /Learning language/ }).click();
      await expect(languages).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  }
});

test("Discover keeps hidden picks after settings change", async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&coastHome&coastAccount");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.waitFor();
  const more = nav.getByRole("button", { name: /More/ });
  if (await more.isVisible()) await more.click();
  await page
    .getByRole("button", { name: /Discover/ })
    .first()
    .click();
  const pick = page.locator(".discover-page > article h2");
  await expect(pick).toHaveText("夕暮れの灯台");
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await page.getByRole("button", { name: "Recommendations" }).click();
  const dialog = page.getByRole("dialog", { name: "Recommendations" });
  await dialog.getByLabel("Difficulty").selectOption("Comfortable");
  await dialog.getByRole("button", { name: "See my picks" }).click();
  await expect(pick).not.toHaveText("夕暮れの灯台");
  await page.getByRole("button", { name: "Show hidden titles" }).click();
  await expect(pick).toHaveText("夕暮れの灯台");
  await page.getByRole("button", { name: "Open book" }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
});

test("Tray preview keeps sync and recording dialogs independent", async ({
  page,
}) => {
  test.skip(test.info().project.name !== "desktop");
  await page.goto("/qa/reading.html?shows&library&coastAccount&coastDesktop");
  await page.locator(".showCard").first().waitFor();
  await page.evaluate(() => {
    history.pushState(null, "", "/settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();
  await button("Background listening").click();
  await page.getByRole("button", { name: /Desktop tray/ }).click();
  await button("Show or hide Soak menu").click();
  await expect(button("Quit")).toBeHidden();
  await button("Show or hide Soak menu").click();
  await button("Quit").click();
  await button("Reopen Soak").click();
  await button("Sync details").click();
  await expect(button("Sync now")).toBeVisible();
  await page.keyboard.press("Escape");
  await button("Preview recording alert").click();
  await button("Dismiss").click();
  await button("Show Soak").click();
  await expect(button("Review listening consent")).toBeVisible();
});
