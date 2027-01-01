import { rainInPassage } from "../readingLookups";
import { test, type Page } from "@playwright/test";

export function usesHttpAudio(mode: string) {
  // Episode audio carries a capture query. Adding one to a blob URL
  // invalidates it. Windows WebKit also needs HTTP for reading clips.
  return (
    mode === "episode" ||
    (process.platform === "win32" &&
      test.info().project.use.browserName === "webkit")
  );
}

async function open(page: Page, mode: string, flags = "") {
  await page.goto(
    `/qa/reading.html?wordDialog=${mode}&ankiFilePreview${flags}` +
      // The 3.5s sentence stop needs room before the clip's natural end.
      (usesHttpAudio(mode) ? "&httpAudio=long" : ""),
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
