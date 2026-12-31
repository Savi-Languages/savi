import { expect, test, type Page } from "@playwright/test";

async function ratingsStayPut(page: Page, selector: string) {
  const footer = page.locator(selector);
  const main = page.locator("main");
  const footerTop = async () =>
    footer.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const container = (
        el.closest("main") ??
        (el.getRootNode() as ShadowRoot).host.closest("main")!
      ).getBoundingClientRect();
      return {
        top: Math.round(r.top),
        fits: r.bottom <= container.bottom + 1 && r.top >= 0,
      };
    });
  const start = await footerTop();
  expect(start.fits).toBe(true);
  await main.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  expect((await footerTop()).fits).toBe(true);
  await main.evaluate((el) => {
    el.scrollTop = 0;
  });
  expect((await footerTop()).top).toBe(start.top);
}

test("card settings, sentence meaning, grading and review navigation", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&cardMeanings");
  await page.screenshot({ path: "../../.test-runtime/mixed-home.png" });
  await page.getByRole("button", { name: "Review options" }).click();
  await page.getByText("Card display", { exact: true }).click();
  const display = page.getByRole("dialog", { name: "Card display" });
  const audio = display.getByRole("checkbox", { name: "Word audio" });
  await expect(audio).toBeChecked();
  await audio.uncheck();
  await expect(audio).not.toBeChecked();
  await display.getByRole("button", { name: "Done", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Review options" })
    .getByRole("button", { name: "Done", exact: true })
    .click();
  await page.getByRole("button", { name: "Start review", exact: true }).click();
  await expect(page.locator(".review-context-line")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Play this line/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: "Card details", exact: true }).click();
  await expect(page.getByText("Full sentence in context.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Kanji and mnemonics" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Play this line/ }),
  ).toBeVisible();
  await expect(page.getByText("いちじるしい", { exact: true })).toHaveCount(0);
  await expect(page.getByText("hang, put on")).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Card details" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await ratingsStayPut(page, ".rateFoot");
  await page.screenshot({ path: "../../.test-runtime/mixed-answer.png" });
  await page.getByRole("button", { name: /Remembered/ }).click();
  await expect(page.locator(".review-stage")).toBeVisible();
});

test("episode falls back to sentence speech while grading", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const voice = { lang: "ja", name: "Test" };
    Object.defineProperty(window, "speechSynthesis", {
      value: Object.assign(new EventTarget(), {
        getVoices: () => [voice],
        cancel: () => {},
        speak: (u: SpeechSynthesisUtterance) => {
          document.body.dataset.spoken = u.text;
          u.onstart?.call(u, new Event("start") as SpeechSynthesisEvent);
        },
      }),
    });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class {
        constructor(readonly text: string) {}
      },
    });
  });
  await page.goto("/qa/");
  await page.getByRole("button", { name: "Antihero", exact: true }).click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await page.getByRole("button", { name: /Play episode audio/ }).click();
  await expect(page.getByText("Device voice")).toBeVisible();
  const spoken = await page.locator("body").getAttribute("data-spoken");
  expect(spoken).toContain("弁護士の信用");
  expect(spoken).toContain("低下させた");
  await page.getByRole("button", { name: "Stop voice" }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(page.getByText("Full sentence in context.")).toBeVisible();
  await ratingsStayPut(page, ".episode-grades");
  await page.screenshot({ path: "../../.test-runtime/episode-answer.png" });
});

test("pending settings never flash a download hint or wrong size", async ({
  page,
}) => {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const body = document.body;
      if (
        body?.innerText.includes("Download saved reviews to browse") ||
        body?.innerText.includes("Cards this session: 20")
      )
        body.dataset.flashed = "true";
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await page.goto("/qa/?surface=menu&slowSetup&largeShelf");
  await page.getByRole("button", { name: "Review options" }).click();
  await expect(page.getByLabel("Session size")).toHaveValue("12");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Start review", exact: true }),
  ).toBeEnabled();
  await expect(page.locator("body")).not.toHaveAttribute("data-flashed");
  await page.goto("/qa/?singleCard&slowSetup");
  await page.getByText("Review preferences", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "12", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const direction = page.getByRole("group", { name: "Review mode" });
  const sizes = page.getByRole("group", { name: "Cards per episode set" });
  const lines = await direction.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const label = document.createRange();
      label.selectNodeContents(button);
      return label.getClientRects().length;
    }),
  );
  const rows = await sizes.getByRole("button").evaluateAll((buttons) => {
    const counts = new Map<number, number>();
    for (const button of buttons) {
      const { top, width, height } = button.getBoundingClientRect();
      if (width < 44 || height < 44) return [];
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    return [...counts.values()];
  });
  expect(lines).toEqual([1, 1]);
  expect([[3, 3], [6]]).toContainEqual(rows);
});

test("saves both grades and returns to the show", async ({ page }) => {
  await page.goto("/qa/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Antihero").click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await button("Show answer").click();
  await button("I remembered it").click();
  await button("Show answer").click();
  await page.getByRole("button", { name: /^Forgot/ }).click();
  await expect(
    page.getByRole("heading", { name: "Session complete" }),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
  const totals = page.locator(".due-finish dl");
  await expect(totals.locator("dt")).toHaveText(["Forgot", "Remembered"]);
  await expect(totals.locator("dd")).toHaveText(["1", "1"]);
  await button("Back to episodes").click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Antihero", exact: true }),
  ).toBeVisible();
});
