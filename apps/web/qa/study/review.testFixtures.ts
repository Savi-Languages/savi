import {
  expect,
  type Page,
  type TestInfo,
  type Locator,
} from "@playwright/test";
import { servePlayerAudio, usesPlayerAudio } from "../playerAudio";

export async function blockExternalRequests({ page }: { page: Page }) {
  // Fail closed: fixtures cannot contact a real account/provider if an API path
  // accidentally escapes the in-memory client.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (usesPlayerAudio(url)) return servePlayerAudio(route);
    return route.continue();
  });
}

async function activate(control: Locator, info: TestInfo) {
  if (info.project.use.hasTouch) await control.tap();
  else await control.click();
}

async function checkLayout(page: Page, info: TestInfo, name: string) {
  await page.screenshot({
    path: info.outputPath(`${name}.png`),
    fullPage: true,
  });
  const overflow = await page.locator("main").evaluate((main) =>
    Array.from(main.querySelectorAll<HTMLElement>("*"))
      .filter((el) => {
        if (!el.getClientRects().length || el.closest("textarea")) return false;
        const box = el.getBoundingClientRect();
        const parent = main.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < parent.left - 1 || box.right > parent.right + 1)
        );
      })
      .map((el) => `${el.tagName}: ${el.textContent?.slice(0, 60)}`),
  );
  expect(overflow, `${name}: content should fit the viewport`).toEqual([]);
  if (info.project.use.hasTouch) {
    const small = await page
      .locator(
        'main button:not([aria-label^="Look up "]), main summary, main ' +
          "label:has(input[type=checkbox])",
      )
      .evaluateAll((elements) =>
        elements
          .filter(
            (el) =>
              el.checkVisibility() && el.getBoundingClientRect().height < 44,
          )
          .map((el) => el.textContent?.slice(0, 60)),
      );
    expect(small, `${name}: touch controls need 44px hit areas`).toEqual([]);
    for (const input of await page
      .locator(
        "main textarea:not([readonly]), main input:not([type=checkbox]), " +
          "main select",
      )
      .all()) {
      if (await input.isVisible())
        expect(
          await input.evaluate((el) =>
            parseFloat(getComputedStyle(el).fontSize),
          ),
        ).toBeGreaterThanOrEqual(16);
    }
  }
}

function savedPosition(page: Page, id: string, user = "qa-account") {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw).positionMs;
  }, `savi.pos.u:${user}:ingest:${id}`);
}

export { activate, checkLayout, savedPosition };
