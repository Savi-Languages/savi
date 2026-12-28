import { expect, test } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

test("selected controls stay distinct in high contrast", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Forced-colors emulation on Chromium");
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/qa/?surface=menu");
  const main = page.getByRole("navigation", { name: "Main" });
  const review = main.getByRole("button", { name: "Review" });
  await expect(review).toHaveCSS("outline-style", "solid");
  await expect(main.getByRole("button", { name: "Library" })).not.toHaveCSS(
    "outline-style",
    "solid",
  );
  await page.keyboard.press("Tab");
  await review.focus();
  await expect(review).toHaveCSS("outline-style", "dashed");
  await expect(review).toHaveCSS("text-decoration-line", "underline");
  await page.goto("/qa/reading.html");
  const filters = page.getByRole("group", { name: "Reading status" });
  const all = filters.getByRole("button", { name: "All", exact: true });
  const finished = filters.getByRole("button", { name: "Finished" });
  await expect(all).toHaveCSS("outline-style", "solid");
  await finished.click();
  await expect(finished).toHaveCSS("outline-style", "solid");
  await expect(all).not.toHaveCSS("outline-style", "solid");
});

test("both transcripts follow the system motion setting", async ({ page }) => {
  await page.route("**/v2/**", (route) => route.fulfill({ json: {} }));
  await page.addInitScript(() => {
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (typeof options === "object" && options.block === "center")
        document.body.dataset.followMotion = options.behavior;
      scroll.call(this, options);
    };
  });
  for (const reduce of [true, false]) {
    await page.emulateMedia({
      reducedMotion: reduce ? "reduce" : "no-preference",
    });
    const motion = reduce ? "instant" : "smooth";
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Play passage 1", exact: true })
      .click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-follow-motion",
      motion,
    );
    await page.goto("/qa/?surface=player");
    await page.getByRole("button", { name: "Play from 0:00" }).click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-follow-motion",
      motion,
    );
  }
});

test("all five navigation labels fit when text doubles", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/?surface=menu");
  const nav = page.getByRole("navigation", { name: "Main" });
  const largeText = await page.addStyleTag({
    content: "nav button > span { font-size: 28px }",
  });
  const rows = () =>
    nav.locator("button").evaluateAll((buttons) => {
      const tops = buttons.map((el) => el.getBoundingClientRect().top);
      return new Set(tops).size;
    });
  await expect.poll(rows).toBe(2);
  const controls = nav.getByRole("button");
  await expect(controls).toHaveCount(5);
  for (const control of await controls.all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
    await control.click({ trial: true });
    expect(
      await control.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const label = button.querySelector("span")!.getBoundingClientRect();
        return label.left >= box.left && label.right <= box.right;
      }),
    ).toBe(true);
  }
  await largeText.evaluate((style) => style.remove());
  await expect.poll(rows).toBe(1);
});

test("an open Review page rolls over to a new local day", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-07T07:59:40Z") });
  await page.clock.pauseAt(new Date("2026-12-07T07:59:45Z"));
  await page.goto("/qa/?surface=menu");
  const recall = page.getByRole("region", { name: "Estimated word recall" });
  await expect(recall.getByText("2 words reviewed today")).toBeVisible();
  await page.clock.fastForward(25_000);
  await expect(recall.getByText("0 words reviewed today")).toBeVisible();
  await expect(recall.getByText("Harder to recall")).toBeVisible();
});

test("a short landscape sidebar scrolls without moving the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 220 });
  await page.goto("/qa/?surface=menu");
  const nav = page.getByRole("navigation", { name: "Main" });
  const settings = nav.getByRole("button", { name: "Settings" });
  await settings.focus();
  await expect(settings).toBeInViewport({ ratio: 1 });
  expect(await nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test(
  "Re-listen keeps its last cue through " + "a pause and follows the next one",
  async ({ page }) => {
    await page.route("**/v2/**", (route) => route.fulfill({ json: {} }));
    await page.goto("/qa/?surface=player&cueGaps");
    const cue = page.locator('.line-text [aria-current="true"]');
    await page.getByRole("button", { name: "Play from 0:00" }).click();
    const audio = page.locator("audio");
    await audio.evaluate((el) => {
      el.currentTime = 4.4;
    });
    await expect(cue).toContainText("弁護士");
    await expect
      .poll(() => audio.evaluate((el) => el.currentTime))
      .toBeGreaterThan(5.2);
    await expect(cue).not.toHaveClass(/speaking-cue/);
    await expect(cue).toContainText("弁護士");
    await expect(cue).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(cue).toContainText("本当ですか", { timeout: 12000 });
    await expect(cue).toHaveClass(/speaking-cue/);
    const next = await cue.textContent();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(cue).toHaveText(next!);
    await audio.evaluate((el) => {
      el.currentTime = 6;
    });
    await expect(cue).toContainText("弁護士");
  },
);
