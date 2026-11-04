// Synthetic QA only. Checks real installed WebView error UI, retry, and cache.
import { chromium, expect as baseExpect } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 30000 });
const browser = await chromium.connectOverCDP(process.argv[2]);
try {
  const page = browser.contexts()[0].pages()[0];
  const info = await page.evaluate(() =>
    window.Capacitor.Plugins.App.getInfo(),
  );
  if (info.id !== "com.savilanguages.mobile.qa")
    throw Error("Refusing personal app");
  await page.goto("https://localhost/", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await expect(page.getByText("Savi QA", { exact: true })).toBeVisible();
  // Remove only synthetic QA translation aids, not the account or library.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("savi-reading-cache", 1);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction("cache", "readwrite"),
            store = tx.objectStore("cache");
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            for (const key of keys.result)
              if (String(key).endsWith(":reading-study-v1:translations"))
                store.delete(key);
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      }),
  );
  await page.evaluate(() => {
    window.__qaTranslationFailure = true;
  });
  await page.getByRole("button", { name: "player", exact: true }).click();
  await page
    .getByRole("button", { name: "Player settings", exact: true })
    .click();
  await page
    .getByRole("switch", {
      name: "Sentence translation in word dialogs",
      exact: true,
    })
    .check();
  await page
    .getByRole("switch", { name: "Show translations", exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Close player settings", exact: true })
    .click();
  await page
    .locator(".line-text button.tok")
    .filter({ hasText: "秩序" })
    .click();
  await expect(
    page.getByText(
      "Sentence translation unavailable. Check your connection and retry.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Already know this word", exact: true }),
  ).toBeVisible();
  // Some Android WebViews do not complete CDP screenshots; use native adb
  // capture separately with --no-screenshot without skipping UI assertions.
  if (process.argv[3] !== "--no-screenshot")
    await page.screenshot({
      path: process.argv[3] ?? "/tmp/savi-translation-retry.png",
    });
  await page.evaluate(() => {
    window.__qaTranslationFailure = false;
  });
  await page
    .getByRole("button", { name: "Retry sentence translation", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Sentence translation", exact: true }),
  ).toContainText("You significantly undermined");
  await expect(
    page.getByRole("button", {
      name: "Retry sentence translation",
      exact: true,
    }),
  ).toHaveCount(0);
  console.log(
    "PASS: installed dialog failure, dictionary actions, retry, and " +
      "restored sentence translation",
  );
} finally {
  await browser.close();
}
