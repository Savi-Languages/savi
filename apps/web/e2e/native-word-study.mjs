// Run against an installed Android QA WebView after `adb forward`. Usage: node
// apps/web/e2e/native-word-study.mjs http://127.0.0.1:9227 /tmp/qa-output
import { chromium, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
const [endpoint, output, screenshotMode] = process.argv.slice(2);
if (!endpoint || !output)
  throw Error("Supply a forwarded QA CDP endpoint and screenshot directory.");
mkdirSync(output, { recursive: true });
const browser = await chromium.connectOverCDP(endpoint);
try {
  const page = browser.contexts()[0].pages()[0];
  // Hard stop before any mutation if this is a personal app rather than QA.
  await expect(page.getByText("Savi QA", { exact: true })).toBeVisible();
  const open = page.locator("dialog[open]");
  if (await open.count())
    await open.getByRole("button", { name: /^Close / }).click();
  await page.getByRole("button", { name: "player", exact: true }).click();
  const word = page
    .locator(".line-text button.tok")
    .filter({ hasText: "秩序" });
  await expect(word).toBeVisible();
  await word.click();
  const dialog = page.getByRole("dialog", { name: "秩序", exact: true });
  await expect(dialog.getByText(/order; discipline/)).toBeVisible();
  await dialog.getByRole("button", { name: "Save word", exact: true }).click();
  await expect(
    dialog.getByText("Saved to your Savi bookmarks.", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Learn this word", exact: true })
    .click();
  await expect(
    dialog.getByText("Added to Savi review.", { exact: true }),
  ).toBeVisible();
  console.log("PASS: real shared Save and Learn actions");
  if (screenshotMode !== "--no-screenshots")
    await page.screenshot({ path: `${output}/relisten-dictionary.png` });
  await dialog
    .getByRole("button", { name: "Play sentence", exact: true })
    .click();
  const mainPlay = page.locator(".controls .play-btn");
  const seek = page.locator('.controls input[aria-label="Seek"]');
  await expect(mainPlay).toHaveAttribute("aria-label", "Pause");
  await expect(mainPlay).toHaveAttribute("aria-label", "Play", {
    timeout: 15000,
  });
  const before = Number(await seek.inputValue());
  // The group spans 2,000–5,000 ms; the first cue ends at 3,300 ms.
  // Stopping at the earlier tapped cue is a regression, not a passing replay.
  if (before < 4900 || before > 5300)
    throw Error(
      `Sentence preview missed its complete group boundary: ${before}`,
    );
  await dialog.getByRole("button", { name: "Close 秩序", exact: true }).click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      Number(
        await page
          .getByRole("slider", { name: "Seek", exact: true })
          .inputValue(),
      ),
    )
    .toBeGreaterThanOrEqual(before);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  console.log(
    `PASS: sentence preview and main Play resume from ${before}ms, not zero`,
  );
  await word.click();
  await dialog
    .getByRole("button", { name: "Already know this word", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(word).toHaveClass(/known/);
  console.log("PASS: Mark known closes the dialog and updates the word color");
  await word.click();
  await dialog.getByText("Export to Anki", { exact: true }).click();
  await expect(
    dialog.getByRole("checkbox", {
      name: "Original sentence audio on the back",
    }),
  ).toBeChecked();
  if (screenshotMode !== "--no-screenshots")
    await page.screenshot({ path: `${output}/relisten-anki-options.png` });
  const previousExports = await page.evaluate(async () => {
    const r = await window.Capacitor.nativePromise("Filesystem", "readdir", {
      directory: "CACHE",
      path: "exports",
    }).catch(() => ({ files: [] }));
    return r.files.map((file) => file.name);
  });
  await dialog
    .getByRole("button", { name: "Create Anki deck file", exact: true })
    .click();
  // Native chooser verification is performed with ADB/Maestro after this
  // script; an export error stays in the dialog and makes this assertion fail.
  await expect
    .poll(
      async () =>
        page.evaluate(async (previous) => {
          const r = await window.Capacitor.nativePromise(
            "Filesystem",
            "readdir",
            { directory: "CACHE", path: "exports" },
          ).catch(() => ({ files: [] }));
          for (const file of r.files.filter(
            (file) => !previous.includes(file.name),
          )) {
            const result = await window.Capacitor.nativePromise(
              "Filesystem",
              "stat",
              {
                directory: "CACHE",
                path: `exports/${file.name}/Savi-card.apkg`,
              },
            ).catch(() => null);
            if (result?.size > 0) return true;
          }
          return false;
        }, previousExports),
      { timeout: 30000 },
    )
    .toBe(true);
  console.log(
    "PASS: original-audio Anki package generated in the native export cache",
  );
} finally {
  await browser.close();
}
