import { open, usesHttpAudio } from "./word-dialog-parity.testFixtures";
import { rainInPassage } from "../readingLookups";
import { test, expect } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";

for (const mode of ["reading", "episode"]) {
  test(`${mode} grounds cloud explanations in the surrounding passage`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&cloudCard");
    await sheet
      .getByRole("button", { name: "Show examples and AI explanation" })
      .click();
    const kana = sheet.getByText("おおあめです。");
    await expect(kana).toBeVisible();
    const japanese = sheet.getByText("大雨です。", { exact: true });
    const fontSize = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
    expect(await japanese.evaluate(fontSize)).toBeGreaterThan(
      await kana.evaluate(fontSize),
    );
    const source = sheet.getByText("Source line", { exact: true });
    await expect(source).toBeVisible();
    expect((await source.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await source.click();
    await expect(sheet.locator('details[open] > p[lang="ja"]')).toHaveText(
      "道がぬれています。",
    );
    await source.focus();
    await page.keyboard.press("Space");
    await expect(
      sheet.getByText("道がぬれています。", { exact: true }),
    ).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(
      sheet.getByText("道がぬれています。", { exact: true }),
    ).toBeVisible();
  });
  test(`${mode} opens live word examples on older cloud deployments`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&legacyCloud");
    await sheet
      .getByRole("button", { name: "Show examples and AI explanation" })
      .click();
    await expect(sheet.getByText("It is raining heavily.")).toBeVisible();
    await expect(
      sheet.getByRole("region", { name: "In-context explanation" }),
    ).toContainText("雨 is the subject");
    await expect(
      sheet.getByRole("region", { name: "Kanji and mnemonics" }),
    ).toContainText("あめ");
  });

  test(`${mode} translates and studies the selected word`, async ({ page }) => {
    test.setTimeout(120_000);
    const sheet = await open(page, mode);
    await expect(sheet.getByText("It is raining.")).toHaveCount(0);
    await sheet
      .getByRole("button", { name: "Show examples and AI explanation" })
      .click();
    await expect(sheet.getByLabel("Kanji and mnemonics")).toContainText("雨");
    await expect(sheet.locator(".reading-selected-word")).toHaveText("雨");
    expect(
      await sheet
        .locator(".reading-selected-word")
        .evaluate((e) => e.parentElement?.nextSibling?.textContent),
    ).toBe("。");
    await expect(sheet.getByText("Preceding context")).toHaveCount(0);
    await expect(sheet.getByText("It is raining.")).toBeVisible();
    await expect(sheet.getByLabel("Sentence translation")).toHaveText(
      "The rain stopped, then rain again.",
    );
    await sheet.getByText("Choose a word or phrase").click();
    const selection = page.getByRole("dialog", { name: "Select a phrase" });
    await selection
      .getByRole("button", { name: "Translate selection" })
      .click();
    await expect(
      selection.getByText("rain", { exact: true }).last(),
    ).toBeVisible();
    await selection
      .getByRole("button", { name: "Close Select a phrase" })
      .click();
    await sheet.getByText("Ask a follow-up").click();
    await sheet.getByRole("textbox").fill("How do I read it?");
    await sheet.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(
      sheet.getByText("雨 is read あめ.", { exact: true }),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Play sentence" }).click();
    const audio = page.locator("audio").first();
    if (mode === "episode") {
      const src = await audio.evaluate((e: HTMLAudioElement) => e.src);
      expect(new URL(src).searchParams.get("capture")).toBe("qa-capture-1");
    }
    await waitForAudioProgress(audio, 2);
    await expect
      .poll(() =>
        audio.evaluate(
          (e: HTMLAudioElement) =>
            e.paused && Math.abs(e.currentTime - 3.5) < 0.3,
        ),
      )
      .toBe(true);
    if (mode === "episode") {
      await page.locator("audio").first().dispatchEvent("ended");
      expect(
        await page.evaluate(() => sessionStorage.getItem("qa.episode-ended")),
      ).toBeNull();
    }
    await sheet.getByRole("button", { name: "Save word" }).click();
    await expect(sheet.getByText("Saved to Soak.")).toBeVisible();
    const saved = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("qa.saved-word")!),
    );
    expect(saved.focus).toBe("雨");
    expect(saved.meaning).toBe("rain");
    expect(saved.context).toEqual(["Opening credits.", "猫。"]);
    expect(saved.lineStartMs).toBe(mode === "episode" ? 12000 : 2000);
    await expect(
      sheet.getByText("Export to Anki", { exact: true }),
    ).toHaveCount(0);
    await sheet.getByRole("button", { name: "Learn this word" }).click();
    await expect(sheet.getByText("Added to Soak review.")).toBeVisible();
    await sheet.getByRole("button", { name: "Mark as known" }).click();
    await expect(sheet).toHaveCount(0);
  });

  test(`${mode} checks a clipped range with its own dictionary entry`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&clippedDictionaryHit");
    await sheet.getByText("Choose a word or phrase").click();
    const selection = page.getByRole("dialog", { name: "Select a phrase" });
    await selection
      .getByRole("button", { name: /Character [0-9]+: で$/ })
      .click();
    await selection
      .getByRole("button", { name: "Study selected text" })
      .click();
    const range = page.getByRole("dialog", { name: "で", exact: true });
    const explanation = range.getByRole("region", {
      name: "Phrase in " + "context",
    });
    await expect(explanation).toContainText(
      "It softens the question to “I " + "wonder”.",
    );
    await expect(explanation.locator("mark")).toHaveText("で");
    await expect(range.getByText("at the location of")).toHaveCount(0);
    await expect(
      range.getByRole("button", { name: "Mark as known" }),
    ).toBeDisabled();
    await range.getByRole("button", { name: "Save selection" }).click();
    await expect(range.getByText("Saved to Soak.")).toBeVisible();
    const saved = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("qa.saved-word")!),
    );
    expect(saved).toMatchObject({
      focus: "で",
      meaning: "It softens the question to “I wonder”.",
    });
  });

  test(`${mode} can change occurrences, study a range, and go back`, async ({
    page,
  }) => {
    const sheet = await open(page, mode);
    const native = await sheet.elementHandle();
    const quote = await sheet.locator(".reading-quote").elementHandle();
    await expect(sheet.getByLabel("Kanji and mnemonics")).toContainText("雨");
    await expect(sheet.locator(".reading-quote")).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        sheet.locator(".reading-quote-card").evaluate((card) => {
          const source = card.querySelector(".reading-quote")!;
          const toggle = card.querySelector(".coast-translate")!;
          return (
            source.getBoundingClientRect().bottom <=
            toggle.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
    await sheet.getByRole("button", rainInPassage).first().click();
    expect(await native!.evaluate((el) => el.isConnected)).toBe(true);
    expect(await quote!.evaluate((el) => el.isConnected)).toBe(true);
    await expect(sheet.locator(".reading-selected-word")).toHaveText("雨");
    await expect
      .poll(() =>
        sheet
          .locator(".reading-selected-word")
          .evaluate((e) => e.parentElement?.previousSibling?.textContent ?? ""),
      )
      .toBe("");
    await sheet.getByText("Choose a word or phrase").click();
    const selection = page.getByRole("dialog", { name: "Select a phrase" });
    await selection.getByRole("button", { name: "Character 2: が" }).click();
    await selection.getByRole("button", { name: "Character 2: が" }).click();
    await expect(selection.getByText("Study selected text")).toBeDisabled();
    await selection.getByRole("button", { name: "Character 2: が" }).click();
    await selection.getByRole("button", { name: "Character 1: 雨" }).click();
    await selection
      .getByRole("button", { name: "Study selected text" })
      .click();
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

  test(`${mode} keeps the focused composer in the resized sheet`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 410, height: 890 });
    const sheet = await open(page, mode);
    await sheet.getByText("Ask a follow-up").click();
    const input = sheet.getByRole("textbox");
    await input.fill("How is it pronounced?");
    await page.setViewportSize({ width: 410, height: 540 });
    const body = sheet.locator(".reading-dialog-body");
    await expect
      .poll(() =>
        body.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const field = el.querySelector("textarea")!.getBoundingClientRect();
          const send = el.querySelector("form button")!.getBoundingClientRect();
          return field.top >= bounds.top && send.bottom <= bounds.bottom + 1;
        }),
      )
      .toBe(true);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("How is it pronounced?");
  });

  test(
    `${mode} keeps the next draft ` + `through a failed answer and retry`,
    async ({ page }) => {
      const sheet = await open(page, mode, "&pendingQuestion&failQuestionOnce");
      await sheet.getByText("Ask a follow-up").click();
      const field = sheet.getByRole("textbox");
      const ask = sheet.getByRole("button", { name: "Ask", exact: true });
      const sent = "How is it used here?";
      const draft = "What changes when the speaker repeats it?";
      const release = () =>
        page.evaluate(() =>
          window.dispatchEvent(new Event("qa:finish-answer")),
        );
      await field.fill(sent);
      await ask.click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-pending-question",
        "yes",
      );
      await expect(field).toBeEditable();
      await expect(field).toHaveValue("");
      await field.fill(draft);
      await expect(ask).toBeDisabled();
      await release();
      const retry = sheet.getByRole("button", { name: "Retry question" });
      await expect(retry).toBeVisible();
      await expect(field).toHaveValue(draft);
      await retry.click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-pending-question",
        "yes",
      );
      await release();
      const thread = sheet.getByRole("log");
      await expect(thread.getByText("Read it as ame.")).toBeVisible();
      await expect(thread.getByText(sent, { exact: true })).toHaveCount(1);
      await expect(retry).toHaveCount(0);
      await expect(field).toHaveValue(draft);
      await expect(ask).toBeEnabled();
    },
  );

  test(`${mode} drops a pending answer after changing words`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&pendingQuestion");
    await sheet.getByText("Ask a follow-up").click();
    await sheet.getByRole("textbox").fill("How is it used here?");
    await sheet.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-pending-question",
      "yes",
    );
    await sheet.getByRole("button", rainInPassage).first().click();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa:finish-answer")),
    );
    await expect(page.locator("body")).toHaveAttribute(
      "data-pending-question",
      "done",
    );
    await sheet.getByText("Ask a follow-up").click();
    await expect(sheet.getByRole("textbox")).toBeEmpty();
    await expect(sheet.locator(".reader-message")).toHaveCount(0);
  });

  test(`${mode} word sheet shows bundled kanji when cloud cards fail`, async ({
    page,
  }) => {
    const sheet = await open(page, mode, "&cardUnavailable");
    await sheet
      .getByRole("button", { name: "Show examples and AI explanation" })
      .click();
    const kanji = sheet.getByRole("region", { name: "Kanji and mnemonics" });
    await expect(kanji).toContainText("rain", { timeout: 20_000 });
    await expect(kanji).toContainText("あめ");
    await sheet.getByRole("button", { name: "Retry details" }).click();
    await expect(kanji).toContainText("KANJIDIC");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });
}

test(
  "timed word audio shows its pending " + "action and retries a failed start",
  async ({ page }) => {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        HTMLMediaElement.prototype.play = play;
        return new Promise<void>((_resolve, reject) => {
          window.addEventListener(
            "qa-fail-word-audio",
            () => reject(Error("Unavailable")),
            { once: true },
          );
        });
      };
    });
    await page.goto(
      "/qa/reading.html" + (usesHttpAudio("reading") ? "?httpAudio" : ""),
    );
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: /雨.*look up/ })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    const play = dialog.getByRole("button", { name: "Play word" });
    await play.click();
    const busy = dialog.getByRole("button", { name: "Starting word audio…" });
    await expect(busy).toHaveAttribute("aria-busy", "true");
    await expect(busy).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Play sentence" }),
    ).toBeDisabled();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa-fail-word-audio")),
    );
    await expect(play).toBeEnabled();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await play.click();
    const audio = page.locator("audio");
    await expect
      .poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThan(0.1);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect
      .poll(() =>
        audio.evaluate(
          (el: HTMLAudioElement) =>
            el.paused && Math.abs(el.currentTime - 1) < 0.28,
        ),
      )
      .toBe(true);
  },
);
