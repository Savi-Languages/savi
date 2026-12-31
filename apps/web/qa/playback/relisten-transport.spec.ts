import { expect, test } from "@playwright/test";

test("a cancelled Re-listen drag leaves playback in place", async ({
  page,
}) => {
  await page.goto("/qa/?surface=player&cueGaps&cueEffects");
  await page.getByRole("button", { name: "Play from 0:00" }).click();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const slider = page.getByRole("slider", { name: "Seek", exact: true });
  const clock = () => page.locator("audio").evaluate((a) => a.currentTime);
  const begin = (id: number) =>
    slider.dispatchEvent("pointerdown", {
      pointerId: id,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
    });
  const end = (type: string, id: number) =>
    page.evaluate(
      ([event, pointer]) => {
        window.dispatchEvent(
          new PointerEvent(String(event), {
            bubbles: true,
            pointerId: Number(pointer),
            pointerType: "touch",
          }),
        );
      },
      [type, id] as const,
    );
  const change = (value: number) =>
    slider.evaluate((input, ms) => {
      const field = input as HTMLInputElement;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, String(ms));
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  const at = await clock();
  await begin(5);
  await change(4500);
  await end("pointerup", 8);
  await expect(slider).toHaveValue("4500");
  expect(await clock()).toBeCloseTo(at, 2);
  await end("pointercancel", 5);
  await expect(slider).not.toHaveValue("4500");
  expect(await clock()).toBeCloseTo(at, 2);
  await begin(6);
  await change(6000);
  await end("pointerup", 6);
  await expect.poll(clock).toBeCloseTo(6, 1);
  await expect(page.locator(".line-text [aria-current=true]")).toContainText(
    "弁護士",
  );
  await slider.focus();
  await page.keyboard.press("Home");
  await expect.poll(clock).toBeCloseTo(0, 1);
});

test("next and previous follow speech across a sound-only caption", async ({
  page,
}) => {
  await page.goto("/qa/?surface=player&cueEffects&cueGaps");
  const current = page.locator(".line-text [aria-current=true]");
  const effect = page.locator(".line").filter({ hasText: "（エンジン音）" });
  await expect(
    effect.getByRole("button", { name: "Play from 0:05" }),
  ).toBeVisible();
  await expect(
    effect.getByRole("button", { name: /^Flag line/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Play from 0:00" }).click();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Next line", exact: true }).click();
  await expect(current).toHaveText("本当ですか？");
  await expect(
    page.getByRole("button", { name: "Next line", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Previous line", exact: true })
    .click();
  await expect(current).toContainText("弁護士");
});

test("credits speech and holds the highlight through effects", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const heard: number[] = [];
    Object.assign(window, { heardCues: heard });
    window.addEventListener("qa:heard-cue", (event) =>
      heard.push((event as CustomEvent<{ lineId: number }>).detail.lineId),
    );
  });
  await page.goto("/qa/?surface=player&cueEffects&cueGaps");
  const events = () =>
    page.evaluate(() => (window as Window & { heardCues: number[] }).heardCues);
  await page.getByRole("button", { name: "Play from 0:00" }).click();
  await expect.poll(events, { timeout: 15_000 }).toContain(0);
  await expect.poll(events, { timeout: 15_000 }).toContain(1);
  expect(await events()).toEqual([0, 1]);
});

test("Episode search moves to the selected transcript time", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?wordDialog=episode&ankiFilePreview");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Listen").click();
  await btn("Player settings").click();
  await btn("Find in episode").click();
  const input = page.getByRole("searchbox", { name: "Search transcript" });
  await input.fill("missing");
  await expect(page.getByText("No matches", { exact: true })).toBeVisible();
  await input.fill("雨");
  await page
    .getByRole("dialog", { name: "Find in episode" })
    .getByRole("button", { name: /雨/ })
    .first()
    .click();
  await expect(page.getByRole("slider", { name: "Seek" })).toHaveValue("2000");
  await expect(btn("Listen")).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(input).toHaveValue("雨");
  await page.keyboard.press("Escape");
  await btn("Read").click();
  await expect(btn("Read")).toHaveAttribute("aria-pressed", "true");
  await page
    .locator(".line-text")
    .getByRole("button", { name: "雨", exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("dialog", { name: "雨", exact: true }),
  ).toBeVisible();
});

test("Episode search restores repeated offline translation hits", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?wordDialog=episode&ankiFilePreview&longTranscript" +
      "&findOffline",
  );
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Player settings").click();
  await btn("Find in episode").click();
  const dialog = page.getByRole("dialog", { name: "Find in episode" });
  const field = dialog.getByRole("searchbox");
  await page.context().setOffline(true);
  await field.fill("gato");
  await expect(dialog.getByRole("status")).toHaveText("No matches");
  await field.fill("downpour");
  const matches = dialog.getByRole("button", { name: /Translation.*雨/ });
  await expect(matches).toHaveCount(30);
  await expect(dialog.getByRole("status")).toHaveText("61 lines");
  const body = dialog.locator(".reading-dialog-body");
  await body.evaluate((el) => (el.scrollTop = 75));
  await matches.nth(1).focus();
  const scroll = await body.evaluate((el) => el.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await expect(btn("Read")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Seek" })).toHaveValue("8000");
  await page.goBack();
  await expect(field).toHaveValue("downpour");
  await expect(matches).toHaveCount(30);
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(scroll);
});

test("Episode search keeps flags and returns to the complete list", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?wordDialog=episode&ankiFilePreview");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const flag = page
    .getByRole("button", { name: /^Flag line .* for review/ })
    .first();
  await flag.click();
  await expect(
    page.getByRole("button", { name: /^Line .* flagged/ }).first(),
  ).toBeVisible();
  await btn("Player settings").click();
  await btn("Find in episode").click();
  const dialog = page.getByRole("dialog", { name: "Find in episode" });
  await expect(dialog).toHaveClass(/reading-dialog-sheet/);
  await btn("Flagged").click();
  await expect(dialog.getByRole("status")).toHaveText("1 line");
  await btn("All lines").click();
  await expect(dialog.getByRole("status")).not.toHaveText("1 line");
});
