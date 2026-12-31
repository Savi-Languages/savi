import { expect, test } from "@playwright/test";

test("account checks isolate retries and allow a cancelled sign-out", async ({
  page,
}, info) => {
  const phone = info.project.name === "small-phone";
  await page.addInitScript((dark) => {
    localStorage.setItem("soak.appearance", dark ? "dark" : "light");
  }, phone);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/qa/reading.html?shows&library&coastAccount", {
    waitUntil: "commit",
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav).toBeVisible({ timeout: 30_000 });
  const more = nav.getByRole("button", { name: /More/ });
  if (await more.isVisible()) await more.click();
  await button("Settings").first().click();
  await button("Account").click();
  await button("Help with connections").click();
  const help = page.getByRole("dialog", { name: "Help with connections" });
  await expect(help.locator("time")).toHaveCount(4, { timeout: 20000 });
  await help.locator("summary").filter({ hasText: "Audio library" }).click();
  await button("Recheck Audio library").click();
  await expect(button("Recheck Audio library")).toBeEnabled();
  const times = () =>
    help
      .locator("time")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("datetime")),
      );
  const previous = await times();
  expect(previous).toHaveLength(4);
  await page.screenshot({ path: info.outputPath("health.png") });
  await page.context().setOffline(true);
  await expect(help.getByText("Offline", { exact: true })).toHaveCount(4);
  await expect(button("Recheck Audio library")).toBeDisabled();
  await button("Close Help with connections").click();
  await button("Help with connections").press("Enter");
  await expect(help.getByText("Offline", { exact: true })).toHaveCount(4);
  expect(await times()).toEqual(previous);
  const progress = help.locator("summary").filter({ hasText: "Progress sync" });
  const direction = () =>
    progress.evaluate((el) => getComputedStyle(el, "::after").transform);
  const collapsed = await direction();
  await progress.press("Enter");
  await expect(button("Recheck Progress sync")).toBeDisabled();
  expect(await direction()).not.toBe(collapsed);
  await expect(help.getByText(/pending changes|\d+ pending/i)).toHaveCount(0);
  expect(
    await help.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("health-offline.png") });
  await button("Close Help with connections").click();
  await button("Sign out").click();
  const dialog = page.getByRole("dialog", { name: "Sign out?" });
  await expect(dialog.getByText(/Unsent changes/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sync now" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.signedOut")),
  ).toBeNull();
  await button("Sign out").click();
  await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("qa.signedOut")))
    .toBe("yes");
});
