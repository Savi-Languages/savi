// Installed Android QA WebView; never run synthetic checks in the personal app.
// Usage: node apps/web/e2e/native-sentence-translation.mjs
// http://127.0.0.1:9227
import { chromium, expect as baseExpect } from "@playwright/test";
// Android can be heavily throttled by host memory pressure; keep assertions
// intact while allowing the installed WebView time to finish rendering.
const expect = baseExpect.configure({ timeout: 30000 });
const browser = await chromium.connectOverCDP(process.argv[2]);
try {
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(30000);
  await expect(page.getByText("Savi QA", { exact: true })).toBeVisible();
  // Recover a drawer left open by an interrupted device run.
  await page.reload();
  await expect(page.getByText("Savi QA", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "player", exact: true }).click();
  const word = page
    .locator(".line-text button.tok")
    .filter({ hasText: "秩序" });
  const setting = page.getByRole("switch", {
    name: "Sentence translation in word dialogs",
    exact: true,
  });
  await page
    .getByRole("button", { name: "Player settings", exact: true })
    .click();
  await expect(setting).toBeChecked();
  await page
    .getByRole("switch", { name: "Show translations", exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Close player settings", exact: true })
    .click();
  await word.click();
  await expect(
    page.getByRole("region", { name: "Sentence translation", exact: true }),
  ).toContainText(
    "You significantly undermined the trust and order of the legal profession.",
  );
  await page.getByRole("button", { name: "Close 秩序", exact: true }).click();
  await page
    .getByRole("button", { name: "Player settings", exact: true })
    .click();
  await setting.uncheck();
  await page
    .getByRole("button", { name: "Close player settings", exact: true })
    .click();
  await word.click();
  await expect(
    page.getByRole("dialog", { name: "秩序", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Sentence translation", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "player", exact: true }).click();
  await page
    .getByRole("button", { name: "Player settings", exact: true })
    .click();
  await expect(setting).not.toBeChecked();
  await setting.check();
  await page
    .getByRole("button", { name: "Close player settings", exact: true })
    .click();
  console.log(
    "PASS: Re-listen default-on, transcript independence, explicit off " +
      "survives reload",
  );

  await page.goto(new URL("/?readingQA=1", page.url()).href);
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  const readerSetting = page.getByRole("checkbox", {
    name: "Sentence translation in word dialogs",
    exact: true,
  });
  await expect(readerSetting).toBeChecked();
  await page.getByLabel("Show English translations", { exact: true }).uncheck();
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  const readerWord = page.locator('[data-sentence="0"] .reading-word').first();
  await readerWord.click();
  await expect(
    page.getByRole("region", { name: "Sentence translation", exact: true }),
  ).toContainText("The rain stopped.");
  console.log(
    "PASS: Reading shows full-sentence translation with passage " +
      "translations off",
  );
} finally {
  await browser.close();
}
