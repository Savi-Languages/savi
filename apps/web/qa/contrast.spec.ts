import { expect, test, type Locator, type Page } from "@playwright/test";
import { contrast } from "./contrast";

// Compare painted glyphs and field fill to independent sRGB design values.
// Sample solid pixels so font rasterization varies without changing the test.
async function checkSearchImage(target: Locator, dark: boolean) {
  const png = await target.screenshot({
    animations: "disabled",
    scale: "css",
  });
  const counts = await target.page().evaluate(
    async ({ base64, dark }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const canvas = document.createElement("canvas");
      const w = (canvas.width = image.width);
      const h = (canvas.height = image.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const ink = dark ? [174, 195, 220] : [75, 97, 126];
      const field = dark ? [25, 43, 66] : [241, 245, 249];
      let letters = 0;
      let surface = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (ink.every((c, j) => Math.abs(pixels[i + j] - c) < 26)) letters++;
        if (field.every((c, j) => Math.abs(pixels[i + j] - c) < 4)) surface++;
      }
      return { letters, area: surface / (w * h) };
    },
    { base64: png.toString("base64"), dark },
  );
  expect.soft(counts.letters).toBeGreaterThan(12);
  expect.soft(counts.area).toBeGreaterThan(0.6);
}

async function openSection(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Main" });
  const direct = nav.getByRole("button", { name, exact: true });
  const more = nav.getByRole("button", { name: /More/ });
  await direct.or(more).first().waitFor();
  if (await direct.isVisible()) {
    await direct.click();
  } else {
    await more.click();
    await page
      .getByRole("button", { name: new RegExp(name) })
      .first()
      .click();
  }
}

for (const mode of ["dark", "light"] as const) {
  test.describe("Contrast in " + mode, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(
        (theme) => localStorage.setItem("soak.appearance", theme),
        mode,
      );
    });

    test("Saved hints, tabs and vocabulary links", async ({ page }) => {
      await page.goto("/qa/reading.html?shows&library&coastListen");
      const nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("button", { name: "Stats" }).click();
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await button("Saved").click();
      await expect(page.locator("html")).toHaveAttribute("data-coast", mode);
      await contrast(button("Phrases"), "secondary");
      const field = page.getByPlaceholder("Search words or titles");
      await contrast(field, "placeholder");
      await checkSearchImage(field, mode === "dark");
      await field.focus();
      await contrast(field, "focus");
      await contrast(field, "placeholder");
      await button("Vocabulary").click();
      await contrast(button("Browse all words"), "text");
      await contrast(button("Details"), "text");
    });

    test("Personal stats and keyboard focus", async ({ page }, info) => {
      await page.goto("/qa/reading.html?shows&library&coastListen");
      await openSection(page, "Stats");
      const toggle = page.getByRole("button", { name: /Personal stats/ });
      await toggle.press("Enter");
      const saved = page.getByText("Saved · 7", { exact: true });
      await expect(saved).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("html")).toHaveAttribute("data-coast", mode);
      await contrast(toggle, "text");
      await contrast(toggle, "focus");
      await contrast(saved, "text");
      await contrast(page.getByText(/Excludes imported time/), "secondary");
      const refresh = page.getByRole("button", { name: "Refresh stats" });
      await toggle.press("Tab");
      await expect(refresh).toBeFocused();
      await contrast(refresh, "focus");
      await page.screenshot({
        path: info.outputPath("stats-" + mode + ".png"),
      });
      await toggle.press("Space");
      await expect(saved).toHaveCount(0);
    });

    test("Practice actions, metadata and icons", async ({ page }) => {
      await page.goto("/qa/reading.html?shows&library&coastHome&practice");
      await openSection(page, "Practice");
      const hero = page.locator(".practice-hero");
      await contrast(hero.locator("small"), "text");
      await contrast(hero.locator("strong"), "study");
      await contrast(hero.locator("span"), "secondary");
      await contrast(hero.locator("svg"), "control");
    });

    test("reading text and pronunciation", async ({ page }) => {
      await page.goto("/qa/reading.html?shows&library&coastHome");
      const nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("button", { name: "Home" }).click();
      await page.locator(".continueHero strong").first().click();
      const guide = page
        .locator(".reading-word rt")
        .filter({ hasText: "うみ" });
      await contrast(guide.first().locator(".."), "study");
      await contrast(guide.first(), "study");
      await page
        .getByRole("button", { name: /^丘.*look up/i })
        .first()
        .click();
      await contrast(
        page.locator(".study-entry > span[lang]").first(),
        "study",
      );
      await contrast(page.locator(".coast-kanji-tile").first(), "study");
    });

    test("viewing history fields and actions", async ({ page }) => {
      await page.goto("/qa/?surface=import");
      await contrast(
        page.getByPlaceholder("Use the same name each time"),
        "placeholder",
      );
      await contrast(page.locator("select").first(), "text");
      const card = page.locator(".coast-activity-file");
      await contrast(card.locator("label"), "text");
      await contrast(card.locator("a"), "text");
      await contrast(card.locator("p").first(), "secondary");
    });
  });
}

test("Appearance follows System and respects explicit choices", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?shows&library");
  await openSection(page, "Settings");
  const field = page.locator(".settings-page").getByRole("searchbox");
  const root = page.locator("html");
  const check = async (mode: string) => {
    await expect(root).toHaveAttribute("data-coast", mode);
    await contrast(field, "placeholder");
  };
  await contrast(field, "placeholder");
  await page
    .getByRole("button", { name: "Review settings", exact: true })
    .click();
  const choose = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await choose("Dark");
  await check("dark");
  await choose("Light");
  await page.emulateMedia({ colorScheme: "dark" });
  await check("light");
  await choose("System");
  await check("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await check("light");
});
