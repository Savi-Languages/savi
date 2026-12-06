import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

test.beforeEach(async ({ browserName, page }) => {
  if (browserName !== "webkit" || process.platform !== "win32") return;
  // Windows WebKit plays HTTP media, but rejects Blob URLs for the same bytes.
  const asset = path.resolve("../mobile/public/qa-speech-ja.m4a");
  await page.addInitScript(
    (url) => {
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) =>
        blob instanceof Blob && blob.type.startsWith("audio/")
          ? location.origin + url
          : original(blob);
    },
    "/@fs/" + asset.replaceAll("\\", "/"),
  );
});

async function open(page: Page, mode: string, flags = "") {
  await page.goto(
    `/qa/reading.html?wordDialog=${mode}&ankiFilePreview${flags}`,
  );
  if (mode === "reading") {
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "雨: look up", exact: true })
      .last()
      .click();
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

for (const mode of ["reading", "episode"]) {
  test(`${mode} opens live word examples on older cloud deployments`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&legacyCloud");
    await expect(sheet.getByText("It is raining heavily.")).toBeVisible();
    await expect(
      sheet.getByRole("region", { name: "In-context explanation" }),
    ).toContainText("雨 is the subject");
    await expect(
      sheet.getByRole("region", { name: "Kanji breakdown" }),
    ).toContainText("あめ");
  });

  test(`${mode} studies and exports the selected word`, async ({ page }) => {
    test.setTimeout(120_000);
    const sheet = await open(page, mode);
    await expect(sheet.getByLabel("Kanji and mnemonics")).toContainText("雨");
    await expect(sheet.locator(".reading-selected-word")).toHaveText("雨");
    expect(
      await sheet
        .locator(".reading-selected-word")
        .evaluate((e) => e.parentElement?.nextSibling?.textContent),
    ).toBe("。");
    await sheet.getByText("Preceding context", { exact: true }).click();
    await expect(sheet.getByText("猫。", { exact: true })).toBeVisible();
    await expect(sheet.getByText("Examples and AI explanation")).toBeVisible();
    await expect(sheet.getByText("It is raining.")).toBeVisible();
    await sheet
      .getByRole("button", {
        name: "Translate selected word or phrase",
      })
      .click();
    await expect(sheet.getByLabel("Selected text translation")).toHaveText(
      "rain",
    );
    await sheet.getByRole("button", { name: "Play sentence" }).click();
    await expect
      .poll(() =>
        page
          .locator("audio")
          .first()
          .evaluate((e: HTMLAudioElement) => e.currentTime >= 2 && e.paused),
      )
      .toBe(true);
    if (mode === "episode") {
      await page.locator("audio").first().dispatchEvent("ended");
      expect(
        await page.evaluate(() => sessionStorage.getItem("qa.episode-ended")),
      ).toBeNull();
    }
    await sheet.getByRole("button", { name: "Save word" }).click();
    await expect(
      sheet.getByText("Saved to your Savi bookmarks."),
    ).toBeVisible();
    const saved = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("qa.saved-word")!),
    );
    expect(saved.focus).toBe("雨");
    expect(saved.context).toEqual(["Opening credits.", "猫。"]);
    expect(saved.lineStartMs).toBe(mode === "episode" ? 12000 : 2000);
    await sheet.getByText("Export to Anki", { exact: true }).click();
    await page.evaluate(() => {
      window.addEventListener(
        "savi.qa.anki-file",
        (e) => {
          sessionStorage.setItem(
            "qa.card",
            JSON.stringify((e as CustomEvent).detail),
          );
        },
        { once: true },
      );
    });
    await sheet.getByLabel("Card front").selectOption("word");
    const create = sheet.getByRole("button", { name: "Create Anki deck file" });
    const canDecode = await page.evaluate(
      () => typeof OfflineAudioContext !== "undefined",
    );
    await create.click();
    if (!canDecode) {
      await expect(sheet.getByRole("alert")).toContainText("text-only card");
      await sheet.getByLabel("Original sentence audio on the back").uncheck();
      await create.click();
    }
    await expect
      .poll(() => page.evaluate(() => !!sessionStorage.getItem("qa.card")))
      .toBe(true);
    const card = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("qa.card")!),
    );
    expect(card.front).toBe("雨");
    if (canDecode) expect(card.audioBase64.slice(0, 5)).toBe("UklGR");
    else expect(card.audioBase64).toBeUndefined();
    await sheet.getByRole("button", { name: "Learn this word" }).click();
    await expect(sheet.getByText("Added to Savi review.")).toBeVisible();
    await sheet.getByRole("button", { name: "Already know this word" }).click();
    await expect(sheet).toHaveCount(0);
  });

  test(`${mode} can change occurrences, study a range, and go back`, async ({
    page,
  }) => {
    const sheet = await open(page, mode);
    await sheet.getByRole("button", { name: "雨: look up" }).first().click();
    await expect(sheet.locator(".reading-selected-word")).toHaveText("雨");
    await expect
      .poll(() =>
        sheet
          .locator(".reading-selected-word")
          .evaluate((e) => e.parentElement?.previousSibling?.textContent ?? ""),
      )
      .toBe("");
    await sheet.getByText("Choose a word or phrase").click();
    await sheet.getByRole("button", { name: "Character 1: 雨" }).click();
    await sheet.getByRole("button", { name: "Character 2: が" }).click();
    await sheet.getByRole("button", { name: "Study selected text" }).click();
    const phrase = page.getByRole("dialog", { name: "雨が", exact: true });
    await expect(phrase).toBeVisible();
    expect(
      (await phrase.locator(".reading-selected-word").allTextContents()).join(
        "",
      ),
    ).toBe("雨が");
    await page.evaluate(() =>
      window.dispatchEvent(new Event("savi:native-back", { cancelable: true })),
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test(`${mode} word sheet shows bundled kanji when cloud cards fail`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&cardUnavailable");
    const kanji = sheet.getByRole("region", { name: "Kanji breakdown" });
    await expect(kanji).toContainText("rain", { timeout: 20_000 });
    await expect(kanji).toContainText("あめ");
    await sheet.getByRole("button", { name: "Retry details" }).click();
    await expect(kanji).toContainText("KANJIDIC");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });
}
