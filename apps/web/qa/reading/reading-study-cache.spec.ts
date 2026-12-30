import { rainLookup } from "../readingLookups";
import { probeReadingWav, readingWavBytes } from "../readingWav";
import { test, expect, type Page } from "@playwright/test";

async function openWord(page: Page, query: string) {
  await page.goto("/qa/reading.html" + query);
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  return page.getByRole("dialog", { name: "雨", exact: true });
}

test("a saved word definition and contextual translation open offline", async ({
  page,
}) => {
  // Hold real device writes briefly, as can happen when another tab is saving.
  // Reload the moment both results are visible.
  await page.addInitScript(() => {
    if (!navigator.locks) return;
    const request = navigator.locks.request.bind(navigator.locks);
    Object.defineProperty(navigator.locks, "request", {
      value: (name: string, ...args: unknown[]) => {
        if (!name.includes(":reading-study-v1:"))
          return Reflect.apply(request, navigator.locks, [name, ...args]);
        const action = args.pop() as (lock: Lock) => Promise<unknown>;
        return Reflect.apply(request, navigator.locks, [
          name,
          ...args,
          async (lock: Lock) => {
            await new Promise((resolve) => setTimeout(resolve, 700));
            return action(lock);
          },
        ]);
      },
    });
  });
  for (const query of ["", "?studyOffline=1"]) {
    const sheet = await openWord(page, query);
    await expect(
      sheet.getByRole("listitem").filter({ hasText: /^rain$/ }),
    ).toBeVisible();
    await expect(sheet.getByLabel("Sentence translation")).toHaveText(
      "The rain stopped.",
    );
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet.getByText("Export to Anki")).toHaveCount(0);
  }
});

// Isolate the players so one clip cannot satisfy the next assertion.
for (const clip of ["word", "sentence"]) {
  test(`the word sheet plays ${clip} audio`, async ({ page }, info) => {
    const sheet = await openWord(page, "");
    const decoder = await page.evaluate(
      probeReadingWav,
      Buffer.from(readingWavBytes()).toString("base64"),
    );
    const name = "Play " + clip;
    const button = sheet.getByRole("button", { name, exact: true });
    const audio = page.locator("audio");
    // Both clips start at zero. The one-second word must not satisfy the
    // three-second sentence check, even if a slow browser misses a poll.
    await audio.evaluate(
      (element: HTMLAudioElement, minimum) => {
        element.addEventListener("timeupdate", () => {
          if (element.currentTime > minimum) element.dataset.played = "true";
        });
      },
      clip === "sentence" ? 1.25 : 0,
    );
    await button.click();
    if (!decoder) {
      info.annotations.push({
        type: "media capability",
        description: "Independent WAV unsupported. Checked playback error.",
      });
      await expect(sheet.getByRole("alert")).toContainText("Playback failed");
      await expect(button).toBeEnabled();
      await expect(sheet.getByLabel("Sentence translation")).toHaveText(
        "The rain stopped.",
      );
      return;
    }
    await expect(audio).toHaveAttribute("data-played", "true", {
      timeout: 15000,
    });
    await expect(sheet.getByRole("alert")).toHaveCount(0);
  });
}

test("keeps earlier translations offline and refreshes them online", async ({
  page,
}) => {
  for (const [query, translation] of [
    ["", "The rain stopped."],
    ["?studyOffline=1&restoreV3Translation", "Previous device translation."],
    ["", "The rain stopped."],
    ["?studyOffline=1", "The rain stopped."],
  ]) {
    const sheet = await openWord(page, query);
    await expect(sheet.getByLabel("Sentence translation")).toHaveText(
      translation,
    );
  }
});
