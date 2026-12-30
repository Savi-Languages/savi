import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/qa/reading.html?shows&library&coastListen");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click();
});

test("calendar paging and activity details keep independent controls", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: /View streak calendar/ }).click();
  const dialog = page.getByRole("dialog", { name: "Streak calendar" });
  await expect(dialog.getByText("Best in 90 days")).toBeVisible();
  await expect(dialog.getByRole("button", { pressed: true })).toHaveCount(1);
  await expect(dialog.locator('[aria-current="date"]')).toHaveCount(1);
  const rest = dialog.getByRole("button", { name: /Rest day/ }).first();
  await rest.focus();
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByText("Rest day · No measured activity"),
  ).toBeVisible();
  for (let i = 0; i < 3; i++) await click("Earlier dates");
  await expect(
    dialog.getByRole("button", { name: "Earlier dates" }),
  ).toBeDisabled();
  const grid = dialog.locator(".calendar-days");
  await expect(grid.getByRole("button")).toHaveCount(6);
  const aligned = await grid.evaluate((el) => {
    const headings = [...el.querySelectorAll("small")];
    return [...el.querySelectorAll("button")].map((button, i) => {
      const label = headings[i].getBoundingClientRect();
      const date = button.getBoundingClientRect();
      return date.top >= label.bottom && Math.abs(date.left - label.left) < 1;
    });
  });
  expect(aligned).toEqual(Array(6).fill(true));
  const first = grid.getByRole("button").first();
  await first.press("Enter");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first).toBeFocused();
  const focus = await first.evaluate((el) => {
    const style = getComputedStyle(el);
    const width = parseFloat(style.outlineWidth);
    return { width, overhang: width + parseFloat(style.outlineOffset) };
  });
  expect(focus.width).toBeGreaterThan(0);
  expect(focus.overhang).toBeLessThanOrEqual(0);
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    // The navigation buttons extend into the scroll container's padding.
    const panel = dialog.locator(".reading-dialog-body");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: info.outputPath("calendar-" + theme + ".png"),
      animations: "disabled",
    });
  }
  for (let i = 0; i < 3; i++) await click("Later dates");
  await expect(grid.locator('[aria-current="date"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await click("Activity details");
  await click("Table");
  await expect(page.getByRole("table")).toBeVisible();
  await click("Chart");
  await click("Activity breakdown and sources");
  await click("Back to Activity details");
  await click("Back to Stats");
  await expect(
    page.getByRole("button", { name: /View streak calendar/ }),
  ).toBeVisible();
});

test("word filters, search, dictionary and back navigation", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Vocabulary" }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByLabel("Words gained period").selectOption("30");
  await expect(page.getByText("+82", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Known/ }).click();
  const status = page.getByRole("button", { name: /Word status/ });
  await expect(status).toContainText("Known");
  await expect(page.getByText("6 words", { exact: true })).toBeVisible();
  await status.click();
  await page.getByRole("button", { name: "All statuses", exact: true }).click();
  await page.getByRole("searchbox").fill("鏡");
  await expect(page.getByText("1 word", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /鏡/ }).click();
  await expect(page.getByText("mirror", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Dictionary meanings" }).click();
  await expect(page.getByText("JMdict / EDRDG")).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Dictionary", exact: true }),
  ).toContainText("mirror");
  await page.getByRole("button", { name: "Kanji breakdown" }).click();
  await expect(page.locator(".kanji-sheet strong")).toHaveText("鏡");
  await expect(page.locator(".kanji-sheet")).toContainText("かがみ");
  const card = page.locator(".kanji-sheet .coast-kanji-card");
  await expect(card).toHaveCSS("text-align", "left");
  await expect(card.locator(".coast-kanji-info")).toHaveCSS(
    "text-align",
    "left",
  );
  await expect(card).toContainText("RTK #522");
  await expect(card).toContainText(/JLPT N[1-5]/);
  expect(
    await card.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Offline dictionary", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Download Japanese dictionary" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Word progress" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back to word stats" }).click();
  await expect(
    page.getByRole("button", { name: "Browse all words" }),
  ).toBeVisible();
});

for (const night of [false, true]) {
  test(
    "mixed review uses the shared kanji card in " +
      (night ? "dark" : "light") +
      " mode",
    async ({ page }) => {
      await page.goto(
        "/qa/coast-five.html" + (night ? "?night" : "") + "#answer",
      );
      const card = page.locator(".coast-kanji-card");
      await expect(card).toHaveCSS("display", "grid");
      await expect(card).toHaveCSS("text-align", "left");
      await expect(card).toHaveCSS("padding-left", "14px");
      await expect(card).toHaveCSS(
        "background-color",
        night ? "rgb(25, 43, 66)" : "rgb(241, 245, 249)",
      );
      await expect(card).toContainText("RTK #522");
      await expect(card).toContainText(/JLPT N[1-5]/);
      await card.locator("summary").click();
      await expect(card.locator("details p")).toBeVisible();
      expect(
        await card.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    },
  );
}

test("current library tools and fallback artwork", async ({ page }) => {
  await page.goto("/qa/coast-five.html#shows");
  await expect(page.getByRole("button", { name: "Downloads" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Discover/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.locator(".heroart .coast-cover-placeholder")).toHaveText(
    "夕暮",
  );
});

test("personal stats separate saved totals and due cards", async ({
  page,
}, info) => {
  const button = page.getByRole("button", { name: /Personal stats/ });
  const checkPlacement = async () => {
    const overlaps = await button.evaluate((toggle) => {
      const panel = toggle.closest("section")!.getBoundingClientRect();
      const stats = toggle.closest(".statsPage")!;
      const occupied = [".streakCard", ".streakCard + .timeGraph"];
      return occupied.filter((selector) => {
        const box = stats.querySelector(selector)!.getBoundingClientRect();
        return (
          panel.left < box.right &&
          panel.right > box.left &&
          panel.top < box.bottom &&
          panel.bottom > box.top
        );
      });
    });
    expect(overlaps).toEqual([]);
  };
  await checkPlacement();
  await button.click();
  await expect(page.getByText("Measured today · 14 min")).toBeVisible();
  await expect(page.getByText("Known words · 38")).toBeVisible();
  await expect(page.getByText("Saved · 7", { exact: true })).toBeVisible();
  const due = page.getByText("Episode cards due · 3");
  await due.scrollIntoViewIfNeeded();
  await expect(due).toBeVisible();
  await checkPlacement();
  await page.screenshot({
    path: info.outputPath("personal.png"),
    animations: "disabled",
  });
  await button.click();
  await expect(due).toHaveCount(0);
});
