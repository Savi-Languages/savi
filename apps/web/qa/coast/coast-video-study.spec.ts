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
  for (const [state, word] of [
    ["Learning", "同じ"],
    ["Known", "一度"],
    ["Saved", "言葉"],
    ["All statuses", ""],
  ]) {
    await page.getByRole("button", { name: /^Saved status,/ }).click();
    const chooser = page.getByRole("dialog", { name: "Saved status" });
    const option = chooser.getByRole("button", { name: state, exact: true });
    if (state === "Known") await option.press("Enter");
    else await option.click();
    await expect(saved).toHaveCount(word ? 1 : 3);
    await expect(page.locator(".saved-count span").first()).toHaveText(
      word ? "1 word" : "3 words",
    );
    if (word) await expect(saved).toContainText(word);
    if (state === "Known")
      await page.screenshot({ path: info.outputPath("filtered-known.png") });
  }
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.bookmark-writes")),
  ).toBeNull();
});
