import { open } from "./word-dialog-parity.testFixtures";
import { rainInPassage } from "../readingLookups";
import { test, expect } from "@playwright/test";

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
  await page.goto(
    "/qa/reading.html?wordDialog=episode&longTranscript&httpAudio",
  );
  const root = page.locator(".transcript");
  const middle = root.locator(".line").nth(61);
  const word = middle.getByRole("button", { name: "雨", exact: true }).first();
  await page.evaluate(() => document.fonts.ready);
  await word.evaluate((button) => {
    button.scrollIntoView({ block: "center", behavior: "instant" });
  });
  await expect(word).toBeInViewport({ ratio: 1 });
  // A jump into an unvisited stretch of transcript must keep the tapped
  // word in place, including during the frames before pointerdown.
  const geometry = () =>
    word.evaluate((el) => {
      const list = el.closest(".transcript")!;
      return [list.scrollTop, list.scrollHeight, el.getBoundingClientRect().y];
    });
  const afterJump = await geometry();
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
  expect(original).toEqual(afterJump);
  expect(await geometry()).toEqual(original);
  const close = page.getByRole("button", { name: "Close 雨" });
  await close.click();
  await expect(distant).toHaveCount(0);
  // Restoring distant rows must also preserve the visible word.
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
