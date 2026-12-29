import { rainInPassage } from "../readingLookups";
import { test, type Page } from "@playwright/test";

async function open(page: Page, mode: string, flags = "") {
  // WebKit on Windows needs HTTP audio, including in word-clip playback.
  const httpAudio =
    process.platform === "win32" &&
    test.info().project.use.browserName === "webkit";
  await page.goto(
    `/qa/reading.html?wordDialog=${mode}&ankiFilePreview${flags}` +
      (httpAudio ? "&httpAudio" : ""),
  );
  if (mode === "reading") {
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainInPassage).last().click();
  } else {
    await page
      .locator(".line-text")
      .getByRole("button", {
        name: "雨",
        exact: true,
      })
      .last()
      .click();
  }
  return page.getByRole("dialog", { name: "雨", exact: true });
}

export { open };
