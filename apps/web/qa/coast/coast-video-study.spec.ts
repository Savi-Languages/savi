import { expect, test } from "@playwright/test";

test("video saves retain the exact cue and study state offline", async ({
  page,
}, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "desktop",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&videoStudy&repeatCue" +
      "&studyOffline&auditSaves",
    { waitUntil: "commit" },
  );
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click({ timeout: 40000 });
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  const saved = page.locator(".saved-entry");
  await expect(saved).toHaveCount(3);
  for (const [word, state] of [
    ["言葉", "Saved"],
    ["同じ", "Learning"],
    ["一度", "Known"],
  ]) {
    await saved.filter({ hasText: word }).click();
    const history = page.getByRole("dialog", { name: "Encounter history" });
    await expect(history).toContainText("同じ言葉をもう一度。");
    await expect(history).toContainText("0:18");
    await expect(history.locator("dd").last()).toHaveText(state);
    if (state === "Known")
      await page.screenshot({
        path: info.outputPath("video-known.png"),
      });
    await history
      .getByRole("button", { name: "Close Encounter history" })
      .click();
  }
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.bookmark-writes")),
  ).toBeNull();
});
