import { expect, test } from "@playwright/test";

test("Listen uses timed word study and returns to the same cue", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library&coastListen");
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Home" }).click();
  await page.locator(".continueHero strong").click();
  await page.getByRole("button", { name: "Listen", exact: true }).click();
  const seek = page.locator(".reader-timeline input");
  await expect(seek).toHaveAttribute("max", "37000");
  await seek.focus();
  await seek.press("Home");
  await seek.evaluate((el) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(el, "4000");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const line = page.locator(".coast-listen-copy");
  const mirror = line.getByRole("button", { name: /鏡/ });
  await expect(mirror).toBeVisible();
  await expect(mirror.locator("rt")).toHaveText("かがみ");
  await mirror.click();
  const lookup = page.getByRole("dialog");
  await expect(lookup).toContainText("鏡");
  await page.keyboard.press("Escape");
  await expect(lookup).toHaveCount(0);
  await expect(seek).toHaveValue("4000");
  await expect(page.locator(".book-record button")).toHaveAccessibleName(
    "Play",
  );
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.getByRole("region", { name: "Passages" })).toBeVisible();
});

test(
  "Find in book filters by reading, " + "saved passages and passage number",
  async ({ page }) => {
    await page.goto("/qa/reading.html?shows&library&coastListen");
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: "Home" })
      .click();
    await page.locator(".continueHero strong").click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Book contents" }).click();
    const dialog = page.getByRole("dialog");
    const search = dialog.getByRole("searchbox");
    const body = dialog.locator(".reading-dialog-body");
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(
      dialog.getByRole("button", { name: "Resume reading" }),
    ).toBeInViewport();
    await expect
      .poll(() =>
        dialog.evaluate((el) => {
          const body = el.querySelector(".reading-dialog-body")!;
          const footer = el.querySelector("footer")!;
          return (
            body.getBoundingClientRect().bottom <=
            footer.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
    await search.fill("カガミ");
    const result = dialog.getByRole("button", { name: /銀色の鏡/ });
    await expect(result).toBeVisible();
    await dialog.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(result).toBeVisible();
    await search.fill("砂浜");
    await expect(dialog.getByText("No matching passages")).toBeVisible();
    await dialog.getByRole("button", { name: "Passages", exact: true }).click();
    await search.fill("砂浜");
    await expect(dialog.getByRole("button", { name: /砂浜/ })).toBeVisible();
    await dialog.getByRole("spinbutton").fill("13");
    await dialog.getByRole("button", { name: "Go", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("spinbutton").fill("3");
    await dialog.getByRole("button", { name: "Go", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  },
);

test("translate, select a phrase and return to save a passage", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&library&coastListen");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Home" })
    .click();
  await page.locator(".continueHero strong").click();
  await page
    .getByRole("button", { name: "Open passage 2", exact: true })
    .click();
  const sheet = page.getByRole("dialog", { name: "Passage 2" });
  await expect(sheet.getByLabel("Sentence translation")).toHaveCount(0);
  await sheet
    .getByRole("button", { name: "Show translation", exact: true })
    .click();
  await expect(sheet.getByLabel("Sentence translation")).toContainText(
    "silver mirror",
  );
  await sheet.getByRole("button", { name: "Hide translation" }).click();
  await sheet.getByRole("button", { name: "Select a phrase" }).click();
  await expect(
    page.getByRole("dialog", { name: "Select a phrase" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    sheet.getByRole("button", { name: "Remove saved passage" }),
  ).toBeVisible();
  await sheet.getByRole("button", { name: "Remove saved passage" }).click();
  await expect(
    sheet.getByRole("button", { name: "Save passage" }),
  ).toBeVisible();
  await sheet.getByRole("button", { name: "Save passage" }).click();
  await expect(sheet).toContainText("Passage saved.");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Open passage 2", exact: true })
    .click();
  await expect(
    sheet.getByRole("button", { name: "Remove saved passage" }),
  ).toBeVisible();
});

for (const mode of ["light", "dark"])
  test(
    "Passage controls, steady type and the playback dock in " + mode,
    async ({ page }) => {
      await page.addInitScript(
        (theme) => localStorage.setItem("soak.appearance", theme),
        mode,
      );
      await page.goto("/qa/reading.html?shows&library&coastListen");
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("button", { name: "Home" })
        .click();
      await page.locator(".continueHero strong").click();
      const passage = page
        .locator(".reading-passage")
        .filter({ has: page.locator(".reading-cue") })
        .first();
      const cue = passage.locator(".reading-cue");
      await expect(cue).toBeVisible();
      const boxes = await passage.evaluate((node) =>
        ["button.reading-cue", "p", "button.reading-study"].map((sel) =>
          node.querySelector(sel)!.getBoundingClientRect().toJSON(),
        ),
      );
      expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left + 1);
      expect(boxes[1].right).toBeLessThanOrEqual(boxes[2].left + 1);
      const font = () =>
        passage.locator("p").evaluate((p) => getComputedStyle(p).fontSize);
      const before = await font();
      await cue.click();
      await expect(page.locator(".reading-play")).toHaveAttribute(
        "aria-label",
        "Pause",
      );
      expect(await font()).toEqual(before);
      await page.locator(".book-head>button").first().click();
      const dock = page.locator(".coast-mini");
      await expect(dock).toBeVisible();
      await dock.getByRole("button", { name: "Pause" }).click();
      await expect(
        dock.getByRole("button", { name: "Play", exact: true }),
      ).toBeVisible();
      await dock.locator("strong").click();
      await expect(cue).toBeVisible();
      expect(await font()).toEqual(before);
      await expect(dock).toHaveCount(0);
    },
  );
