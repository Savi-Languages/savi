import { expect, test } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";

test("Saved opens each bookmark and retries removal independently", async ({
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
    "/qa/reading.html?shows&library&coastHome&searchItems" +
      "&savedOrigin&failBookmarkOnce&duplicateSave&auditSaves",
    { waitUntil: "commit" },
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Stats" })
    .click({ timeout: 40000 });
  await button("Saved").click();
  for (const passage of [4, 2]) {
    await button("Passages").click();
    const saved = page.getByRole("region", { name: "Saved passages" });
    const entries = saved.getByRole("button", { name: /Passage \d/ });
    await expect(entries).toHaveCount(2);
    await page
      .getByRole("searchbox", { name: "Search words or titles" })
      .fill("灯台");
    await expect(entries).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("saved.png") });
    await saved
      .getByRole("button", { name: new RegExp("Passage " + passage) })
      .click();
    await expect(button("Open passage " + passage)).toBeInViewport();
    await button("Book options").click();
    await button("Book contents").click();
    await expect(page.getByLabel("Go to passage")).toHaveValue(String(passage));
    await button("Close Book contents").click();
    await button("Back to Saved").click();
  }
  await button("Words").click();
  const search = page.getByRole("searchbox", {
    name: "Search words or titles",
  });
  await expect(page.locator(".saved-entry")).toHaveCount(1);
  await search.fill("ＯＬＤ harbour");
  await expect(page.locator(".saved-entry")).toHaveCount(1);
  await search.fill("ＭＩＲＲＯＲ");
  await expect(page.locator(".saved-entry")).toHaveCount(1);
  await search.fill("");
  await page.locator(".saved-entry").first().click();
  await button("Remove from Saved").click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t remove");
  await button("Remove from Saved").click();
  await expect(page.locator(".saved-entry")).toHaveCount(0);
  await button("Phrases").click();
  await search.fill("Distant shore");
  await expect(page.locator(".saved-entry")).toHaveCount(1);
  await expect(page.locator(".saved-entry")).toContainText("海の鏡");
  const writes = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("qa.bookmark-writes") ?? "[]"),
  );
  expect(writes).toHaveLength(3);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[2].path).not.toBe(writes[1].path);
  for (const write of writes) expect(write.rating).toBe("remove_bookmark");
  await button("Passages").click();
  await expect(
    page
      .getByRole("region", { name: "Saved passages" })
      .getByRole("button", { name: /Passage \d/ }),
  ).toHaveCount(2);
});

test("moment retries preserve flags and source time", async ({
  page,
  browserName,
}, info) => {
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "small-phone",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/qa/reading.html?wordDialog=episode&ankiFilePreview" +
      "&longMoment&failBookmarkOnce&auditSaves" +
      (browserName === "webkit" && process.platform === "win32"
        ? "&httpAudio"
        : ""),
    { waitUntil: "commit" },
  );
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const open = async () => {
    await btn("Player settings").click({ timeout: 40000 });
    await page.getByRole("button", { name: /Save or study this line/ }).click();
  };
  await open();
  const sheet = page.getByRole("dialog", { name: "Save a moment" });
  const save = sheet.getByRole("button", { name: "Save moment", exact: true });
  await expect(save).toBeEnabled();
  await save.press("Enter");
  await expect(sheet.getByRole("alert")).toContainText("Try again");
  await save.click();
  const remove = btn("Remove from Saved");
  await expect(remove).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  const saved = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("qa.saved-word") ?? "null"),
  );
  expect(saved).toMatchObject({
    focus: "",
    lineStartMs: 10000,
    bookmarked: true,
    kind: "bookmark",
    state: "bookmark",
    textTiming: "timed",
  });
  await expect(
    sheet.getByRole("button", { name: /^Line .* flagged/ }),
  ).toHaveCount(0);
  const preview = sheet.locator(".coast-moment-preview");
  await expect(preview).toContainText("Harbour");
  expect(
    await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  expect(
    await sheet
      .locator(".moment-lines")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await expect(btn("Replay this sentence")).toBeInViewport();
  await btn("Replay this sentence").click();
  await waitForAudioProgress(page.locator("audio").first());
  await expect(page.getByText("That audio could not be loaded.")).toHaveCount(
    0,
  );
  await expect(sheet.getByRole("button", { name: /^Flag line/ })).toHaveCount(
    2,
  );
  await page.screenshot({ path: info.outputPath("moment.png") });
  await btn("Return to audio").click();
  await open();
  await remove.click();
  await expect(save).toHaveAttribute("aria-pressed", "false");
  await save.click();
  await expect(remove).toBeEnabled();
  const writes = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("qa.bookmark-writes") ?? "[]"),
  );
  expect(
    writes.map(
      (w: { method: string; rating?: string }) => w.rating ?? w.method,
    ),
  ).toEqual(["POST", "POST", "remove_bookmark", "save_bookmark"]);
});
test("Saved keeps offline locations and retries on reconnect", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "desktop",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const open = async (offline: boolean) => {
    await page.goto(
      "/qa/reading.html?library&coastHome&longSavedTitle" +
        (offline ? "&failReading=offline" : ""),
      { waitUntil: "commit" },
    );
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: "Stats" })
      .click({ timeout: 40000 });
    await button("Saved").click();
    await button("Passages").click();
  };
  const list = page.getByRole("region", { name: "Saved passages" });
  const marks = list.getByRole("button", { name: /Passage [24]/ });
  const fourth = list.getByRole("button", { name: /Passage 4/ });
  await open(false);
  await expect(marks).toHaveCount(2);
  await open(true);
  await page
    .getByRole("searchbox", { name: "Search words or titles" })
    .fill("灯台");
  await expect(marks).toHaveCount(2);
  await expect(fourth).toContainText("Online only");
  await fourth.press("Enter");
  await expect(list.getByRole("alert")).toContainText("Reconnect");
  await expect(list.getByRole("button", { name: /Online only/ })).toHaveCount(
    2,
  );
  expect(
    await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("saved-offline.png") });
  await page.evaluate(() => {
    document.documentElement.dataset.qaReadingRestored = "true";
    window.dispatchEvent(new Event("online"));
  });
  await fourth.click();
  await expect(button("Open passage 4")).toBeInViewport();
  await button("Book options").click();
  await button("Book contents").click();
  await expect(page.getByLabel("Go to passage")).toHaveValue("4");
});

test("shelf display choices persist together for this profile", async ({
  page,
}) => {
  const load = () =>
    page.goto("/qa/reading.html?shows", { waitUntil: "commit" });
  const prefs = () =>
    page
      .getByRole("button", { name: "Book display" })
      .click({ timeout: 40000 });
  await load();
  await prefs();
  const group = page.getByRole("switch", { name: "Group by series" });
  const details = page.getByRole("switch", { name: "Show details" });
  await expect(group).toHaveAttribute("aria-checked", "true");
  await group.click();
  await details.click();
  await page.getByRole("radio", { name: "Level" }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".reading-show-group")).toHaveCount(0);
  await load();
  await prefs();
  await expect(group).toHaveAttribute("aria-checked", "false");
  await expect(details).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Level" })).toBeChecked();
});
