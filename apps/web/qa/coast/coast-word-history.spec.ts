import { expect, test } from "@playwright/test";

test("word history separates checks and recall across reconnects", async ({
  page,
}, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "small-phone",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&videoStudy&repeatCue" +
      "&studyOffline&auditSaves&wordHistory",
    { waitUntil: "commit" },
  );
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click({ timeout: 60000 });
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await page
    .locator(".saved-entry")
    .filter({ hasText: "同じ" })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Encounter history" });
  const toggle = dialog.getByRole("button", { name: "Vocabulary timeline" });
  const sheet = dialog.getByRole("region", { name: "Vocabulary timeline" });
  const source = dialog.getByRole("article");
  await expect(source).toHaveCount(3);
  await expect(source.nth(0)).toContainText("同じ場所で待つ。");
  await expect(source.nth(1)).toContainText("0:18");
  await expect(source.nth(2)).toContainText("0:10");
  await toggle.press("Enter");
  const rows = sheet.getByRole("listitem");
  await expect(rows).toHaveCount(7);
  await expect(rows.locator("strong")).toHaveText([
    "Used in a reply",
    /Comprehension · Remembered/,
    "Listening check · Missed",
    "Reading check · Remembered",
    "Saved while reading",
    "Saved from a recording",
    "Looked up",
  ]);
  await expect(sheet).toContainText("Too few checks to be sure");
  await sheet
    .locator("h3")
    .first()
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: info.outputPath("timeline.png") });
  await expect(sheet).toContainText("First shown");
  await expect(sheet).toContainText("Latest");
  await expect(sheet.locator("dd")).toHaveText([
    "Remembered · 1 check",
    "Missed · 1 check",
  ]);
  await expect(sheet).not.toContainText("同じ場所で待つ。");
  expect(
    await sheet.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await sheet.getByRole("button", { name: "Try listening again" }).click();
  await expect(source.nth(1)).toBeFocused();
  await expect(source.nth(1)).toContainText("Choose Listen");
  await rows.nth(3).getByRole("button", { name: "Show source 1" }).click();
  await expect(source.first()).toBeFocused();

  await toggle.click();
  await page.evaluate(() => sessionStorage.setItem("qa.history-offline", "1"));
  await toggle.click();
  await expect(sheet).toContainText("Offline ·");
  await expect(rows).toHaveCount(7);
  await toggle.click();
  await page.evaluate(() => {
    sessionStorage.removeItem("qa.history-offline");
    sessionStorage.setItem("qa.history-hold", "1");
  });
  await toggle.click();
  await expect
    .poll(() =>
      page.evaluate(() => sessionStorage.getItem("qa.history-pending")),
    )
    .toBe("yes");
  await sheet.getByRole("button", { name: "Remove offline timeline" }).click();
  await expect(sheet).toContainText("Offline timeline removed");
  await page.evaluate(() => {
    sessionStorage.setItem("qa.history-offline", "1");
    window.dispatchEvent(new Event("qa:release-history"));
  });
  await expect
    .poll(() =>
      page.evaluate(() => sessionStorage.getItem("qa.history-pending")),
    )
    .toBeNull();
  await expect(rows).toHaveCount(3);
  await toggle.click();
  await toggle.click();
  await expect(sheet).toContainText("Offline ·");
  await expect(rows).toHaveCount(3);
  await expect(sheet.locator("dd")).toHaveText([
    "No recent check",
    "No recent check",
  ]);
  const clear = sheet.getByRole("button", { name: "Clear account timeline" });
  await expect(clear).toHaveCount(0);
  await toggle.click();
  await page.evaluate(() => {
    sessionStorage.removeItem("qa.history-offline");
    sessionStorage.removeItem("qa.history-hold");
  });
  await toggle.click();
  await expect(clear).toBeVisible();
  await expect(rows).toHaveCount(6);
  await clear.press("Enter");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveCount(6);
  await clear.click();
  const confirm = sheet.getByRole("button", { name: "Confirm clear" });
  await confirm.scrollIntoViewIfNeeded();
  await expect(sheet).toContainText(
    "Saved items, scores and their study records stay in place",
  );
  expect(
    await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath("clear-timeline.png") });
  await page.evaluate(() =>
    sessionStorage.setItem("qa.history-fail-clear", "1"),
  );
  await confirm.click();
  await expect(sheet).toContainText("Couldn’t confirm");
  await expect(rows).toHaveCount(6);
  await page.evaluate(() => sessionStorage.removeItem("qa.history-fail-clear"));
  await confirm.press("Enter");
  await expect(sheet).toContainText("Timeline cleared");
  await expect(rows).toHaveCount(0);
  await expect(source).toHaveCount(3);
  for (const offline of [false, true]) {
    await toggle.click();
    if (offline)
      await page.evaluate(() =>
        sessionStorage.setItem("qa.history-offline", "1"),
      );
    await toggle.click();
    await expect(sheet).toContainText("No activity since");
    if (offline) await expect(sheet).toContainText("Offline ·");
    else await expect(sheet).not.toContainText("Checking history");
    await expect(rows).toHaveCount(0);
  }
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.bookmark-writes")),
  ).toBeNull();
});

for (const removed of [false, true]) {
  test(
    "word history protects a " + (removed ? "removed" : "valid") + " recording",
    async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route(/^https?:/, (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1"
          ? route.continue()
          : route.abort(),
      );
      await page.goto(
        "/qa/reading.html?shows&library&coastHome&videoStudy&repeatCue" +
          "&studyOffline&auditSaves" +
          (removed ? "&removedCue" : ""),
        { waitUntil: "commit" },
      );
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("button", { name: "Stats" })
        .click({ timeout: 45000 });
      await page.getByRole("button", { name: "Saved", exact: true }).click();
      const saved = page.locator(".saved-entry").filter({ hasText: "同じ" });
      if (removed) {
        await expect.soft(saved).not.toContainText("Deleted private", {
          timeout: 1500,
        });
        const search = page.getByRole("searchbox", {
          name: "Search words or titles",
        });
        await search.fill("Deleted private");
        await expect.soft(page.locator(".saved-entry")).toHaveCount(0, {
          timeout: 1500,
        });
        await search.fill("");
      }
      await saved.click();
      const dialog = page.getByRole("dialog", { name: "Encounter history" });
      const button = (name: string) =>
        dialog.getByRole("button", { name, exact: true });
      if (removed) {
        await expect(dialog).toContainText("Source unavailable");
        await expect.soft(dialog).not.toContainText("Deleted private");
        await expect.soft(button("Read")).toBeDisabled({ timeout: 1500 });
        await expect.soft(button("Listen")).toBeDisabled({ timeout: 1500 });
        await expect
          .soft(button("Card details"))
          .toBeDisabled({ timeout: 1500 });
        await expect(button("Remove from Saved")).toBeEnabled();
        if (await button("Card details").isEnabled()) {
          await button("Card details").click();
          await expect(page.getByRole("dialog")).not.toContainText(
            "Deleted private",
          );
        }
      } else {
        await expect(dialog).toContainText("同じ言葉をもう一度。");
        await expect(dialog).toContainText("0:18");
        await expect(button("Read")).toBeEnabled();
        await expect(button("Listen")).toBeEnabled();
        await expect(button("Card details")).toBeEnabled();
      }
      expect(
        await page.evaluate(() => sessionStorage.getItem("qa.bookmark-writes")),
      ).toBeNull();
    },
  );
}
