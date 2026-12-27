import { rainInPassage } from "./readingLookups";
import { test, expect, type Page } from "@playwright/test";
import { waitForAudioProgress } from "./audioProgress";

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

test("selecting text across the sheet edge keeps the word open", async ({
  page,
}) => {
  const sheet = await open(page, "reading");
  const title = (await sheet
    .getByRole("heading", { name: "Word study" })
    .boundingBox())!;
  const bounds = (await sheet.boundingBox())!;
  const x = title.x + Math.min(8, title.width / 2);
  const outside = Math.max(1, bounds.y - 8);
  await page.mouse.move(x, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, outside, { steps: 4 });
  await page.mouse.up();
  await expect(sheet).toBeVisible();
  await page.mouse.click(x, outside);
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", rainInPassage).last()).toBeFocused();
});

for (const mode of ["reading", "episode"]) {
  test(
    mode + " shares a pending translation with the selected range",
    async ({ page }) => {
      const sheet = await open(page, mode, "&pendingTranslation");
      const state = page.locator("body");
      await expect(state).toHaveAttribute("data-translation-requests", "1");
      await sheet.getByText("Choose a word or phrase").click();
      const selection = page.getByRole("dialog", { name: "Select a phrase" });
      await selection
        .getByRole("button", { name: "Translate selection" })
        .click();
      await expect(
        selection.getByRole("button", { name: "Translating…" }),
      ).toBeDisabled();
      await expect(state).not.toHaveAttribute(
        "data-selection-translation",
        /.*/,
      );
      await page.evaluate(() =>
        dispatchEvent(new Event("qa:finish-translation")),
      );
      await selection
        .getByRole("button", { name: "Close Select a phrase" })
        .click();
      const translation = "The rain stopped, then rain again.";
      await expect(sheet.getByLabel("Sentence translation")).toHaveText(
        translation,
      );
      await expect(state).toHaveAttribute(
        "data-selection-translation",
        translation,
      );
      await expect(state).toHaveAttribute("data-translation-requests", "1");
    },
  );
}

test(
  "uses surrounding original cues for a " +
    "legacy caption with flattened ruby",
  async ({ page }) => {
    const sheet = await open(page, "episode", "&legacyRuby");
    await expect(sheet.getByLabel("Sentence translation")).toHaveText(
      "The rain stopped, then rain again.",
    );
    const context = await page
      .locator("body")
      .getAttribute("data-translation-context");
    expect(JSON.parse(context!)).toEqual({
      before: ["Opening credits.", "猫。"],
      after: ["道がぬれています。"],
    });
  },
);

test("word study keeps a long transcript in place", async ({ page }) => {
  await page.addInitScript(() => {
    const open = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      const rows = document.querySelectorAll(
        ".transcript [data-study-offscreen]",
      );
      this.dataset.captionsAtOpen = String(rows.length);
      open.call(this);
    };
  });
  await page.goto("/qa/reading.html?wordDialog=episode&longTranscript");
  const root = page.locator(".transcript");
  const middle = root.locator(".line").nth(61);
  const word = middle.getByRole("button", { name: "雨", exact: true }).first();
  await page.evaluate(() => document.fonts.ready);
  await word.evaluate((button) => {
    button.scrollIntoView({ block: "center", behavior: "instant" });
  });
  await expect(word).toBeInViewport({ ratio: 1 });
  // As a long transcript scrolls, the browser replaces offscreen row
  // estimates with measured heights. Capture the layout at the actual tap.
  const geometry = () =>
    word.evaluate((el) => {
      const list = el.closest(".transcript")!;
      return [list.scrollTop, list.scrollHeight, el.getBoundingClientRect().y];
    });
  await word.evaluate((el) =>
    el.addEventListener(
      "pointerdown",
      () => {
        const list = el.closest(".transcript")! as HTMLElement;
        list.dataset.tapLayout = JSON.stringify([
          list.scrollTop,
          list.scrollHeight,
          el.getBoundingClientRect().y,
        ]);
      },
      { once: true },
    ),
  );
  const distant = root.locator("[data-study-offscreen]");
  const canSkip = await page.evaluate(() =>
    CSS.supports("content-visibility", "hidden"),
  );
  await word.click();
  if (canSkip) {
    const atOpen = await page
      .getByRole("dialog")
      .getAttribute("data-captions-at-open");
    expect(Number(atOpen)).toBeGreaterThan(1);
    await expect.poll(() => distant.count()).toBeGreaterThan(1);
    await expect(middle).not.toHaveAttribute("data-study-offscreen", "");
  }
  const original = JSON.parse((await root.getAttribute("data-tap-layout"))!);
  expect(await geometry()).toEqual(original);
  const close = page.getByRole("button", { name: "Close 雨" });
  await close.click();
  await expect(distant).toHaveCount(0);
  // Releasing offscreen rows lets the browser refine their estimated
  // heights. Check that scroll anchoring compensates for those changes
  // without moving the word by even one visible pixel.
  const [top, height, y] = await geometry();
  expect(Math.abs(y - original[2])).toBeLessThan(1);
  const reflow = height - original[1];
  expect(Math.abs(top - original[0] - reflow)).toBeLessThanOrEqual(1);
  await expect(word).toBeFocused();
  await word.click();
  await expect(close).toBeVisible();
  if (canSkip) await expect.poll(() => distant.count()).toBeGreaterThan(1);
  await root.evaluate((e) => {
    e.scrollTop = 0;
  });
  await expect(distant).toHaveCount(0);
  await close.click();
  await expect(root.locator(".line").first()).toBeInViewport();
  await page.getByRole("button", { name: "Player settings" }).click();
  if (canSkip) await expect.poll(() => distant.count()).toBeGreaterThan(1);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.height, height: size.width });
  await expect(distant).toHaveCount(0);
  await page.getByRole("button", { name: "Close Player settings" }).click();
  await expect(root.locator(".line").first()).toBeInViewport();
});

test("a failed audio source preserves study and the transcript", async ({
  page,
}) => {
  const sheet = await open(page, "episode");
  await sheet.getByText("Ask a follow-up").click();
  const draft = sheet.getByRole("textbox");
  await draft.fill("Why is this reading used here?");
  // Invalid audio exercises the browser's real media error and auto-retry.
  const audio = page.locator("audio").first();
  await audio.evaluate((el: HTMLAudioElement) => {
    el.src = "data:audio/wav;base64,AA==";
    el.load();
  });
  await expect(page.locator(".player-audio-fault")).toBeAttached({
    timeout: 15000,
  });
  await expect(draft).toHaveValue("Why is this reading used here?");
  await sheet.getByRole("button", { name: "Close 雨", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry audio" })).toBeVisible();
  const word = page.locator(".line-text").getByRole("button", { name: "雨" });
  await word.first().click();
  await expect(page.getByRole("dialog", { name: "雨" })).toBeVisible();
});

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
    await page.goto("/qa/reading.html");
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
      .poll(() => audio.evaluate((el) => el.currentTime))
      .toBeGreaterThan(0.1);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect
      .poll(() =>
        audio.evaluate(
          (el) => el.paused && Math.abs(el.currentTime - 1) < 0.28,
        ),
      )
      .toBe(true);
  },
);
