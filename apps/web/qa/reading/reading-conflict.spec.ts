import { test, expect, type Page } from "@playwright/test";
import type { ReadingRecord } from "../../../../packages/ui/src/lib/reading";

const fixture = "/qa/reading.html";
const open = async (page: Page, offline = false) => {
  await page.goto(fixture + (offline ? "?failReading=offline" : ""));
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await expect(book).toBeVisible({ timeout: 30_000 });
  await book.click();
  await expect(
    page.getByLabel("Audio position", { exact: true }),
  ).toHaveAttribute("max", "12000", { timeout: 15_000 });
};
const snapshot = (page: Page): Promise<ReadingRecord | undefined> =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem("savi.qa.reading.remote") ?? "[]")[0],
  );

async function contents(page: Page) {
  await page.getByRole("button", { name: "Book options" }).click();
  await page.getByRole("button", { name: "Book contents" }).click();
  return page.getByLabel("Go to passage", { exact: true });
}

async function offlineEdit(page: Page, passage: number, time: number) {
  await open(page, true);
  const slider = page.getByLabel("Audio position", { exact: true });
  await slider.evaluate((el: HTMLInputElement, ms) => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(el, String(ms));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, time);
  await expect(slider).toHaveValue(String(time));
  await (await contents(page)).fill(String(passage));
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("button", { name: /雨上がりの散歩/ }),
  ).toBeVisible();
}

// Only the QA server snapshot travels between browser contexts. Each reader
// keeps its own IndexedDB, account preferences and offline checkpoints.
const transfer = (page: Page, record: ReadingRecord) =>
  page.evaluate((row) => {
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify([row]));
  }, record);

for (const choice of ["device", "cloud"]) {
  test(`two offline readers keep the ${choice} choice after reopening`, async ({
    page,
    browser,
    baseURL,
  }, info) => {
    test.setTimeout(240_000);
    const other = await browser.newPage({
      baseURL,
      viewport: { width: 412, height: 915 },
    });
    try {
      const left = new Date(2026, 1, 12, 10, 15);
      const right = new Date(2026, 1, 12, 11, 45);
      await page.addInitScript(
        (theme) => localStorage.setItem("soak.appearance", theme),
        choice === "device" ? "dark" : "light",
      );
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const reader of [page, other]) {
        await reader.routeWebSocket(/.*/, (ws) => ws.close());
        await reader.clock.setFixedTime(left);
        await open(reader);
        await expect
          .poll(async () => (await snapshot(reader))?.version)
          .toBe(2);
      }
      const origin = (await snapshot(page))!;
      await offlineEdit(page, 4, 2600);
      await other.clock.setFixedTime(right);
      await offlineEdit(other, 8, 6100);
      expect(await snapshot(page)).toEqual(origin);
      expect(await snapshot(other)).toEqual(origin);
      await other.goto(fixture);
      await expect
        .poll(async () => (await snapshot(other))?.progress.sentence)
        .toBe(7);
      const newer = (await snapshot(other))!;
      expect(newer.progress.audioMs).toBe(6100);
      await transfer(page, newer);
      await page.clock.setFixedTime(new Date(2026, 1, 13, 12, 30));
      await open(page);
      const sheet = page.getByRole("dialog", { name: "Choose your place" });
      const device = sheet.getByRole("radio", { name: /This device/ });
      const cloud = sheet.getByRole("radio", { name: /Cloud copy/ });
      await expect(device).toHaveAccessibleName(/Passage 4.*10:15.*Audio 0:03/);
      await expect(cloud).toHaveAccessibleName(/Passage 8.*11:45.*Audio 0:06/);
      const preview = sheet.getByLabel("Position preview");
      await device.check();
      await expect(preview).toContainText("Passage 4");
      await cloud.check();
      await expect(preview).toContainText("Passage 8");
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await expect(cloud).toBeChecked();
      await expect(preview).toContainText("Passage 8");
      expect(await snapshot(page)).toEqual(newer);
      await cloud.press("Escape");
      await expect(sheet).toBeHidden();
      expect(await snapshot(page)).toEqual(newer);
      await page.getByRole("button", { name: "Choose your place" }).click();
      const apply = sheet.getByRole("button", {
        name: "Use selected position",
      });
      await expect(apply).toBeDisabled();
      const useDevice = choice === "device";
      const selected = useDevice ? device : cloud;
      await selected.focus();
      await selected.press("Space");
      await expect(apply).toBeEnabled();
      await expect(preview).toBeInViewport();
      expect(
        await sheet.evaluate(
          (dialog) => dialog.scrollWidth <= dialog.clientWidth,
        ),
      ).toBe(true);
      await page.screenshot({ path: info.outputPath("comparison.png") });
      await apply.click();
      await expect(sheet).toBeHidden();
      const settled = (await snapshot(page))!;
      expect(settled.version).toBe(newer.version + Number(useDevice));
      expect(settled.progress.sentence).toBe(useDevice ? 3 : 7);
      expect(settled.progress.audioMs).toBe(useDevice ? 2600 : 6100);
      await transfer(other, settled);
      for (const reader of [page, other]) {
        await open(reader);
        await expect(
          reader.getByLabel("Audio position", { exact: true }),
        ).toHaveValue(String(settled.progress.audioMs));
        await expect(await contents(reader)).toHaveValue(useDevice ? "4" : "8");
      }
    } finally {
      await other.close();
    }
  });
}
