import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { openReadingImport } from "./openReadingImport";
import { rainLookup } from "./readingLookups";
import { mkdir } from "node:fs/promises";
import path from "node:path";

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
});

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = path.resolve(
    "../../.test-runtime/reading/visual",
    info.project.name,
  );
  await mkdir(dir, { recursive: true });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test("reader settings, replay controls, timer, and display persist", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(
    page.getByRole("heading", { name: "雨上がりの散歩", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await shot(page, info, "reader");
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByLabel("Furigana", { exact: true }).uncheck();
  await page.getByLabel("Warm night colors", { exact: true }).check();
  await page
    .getByRole("combobox", { name: "Reading text size", exact: true })
    .selectOption("24");
  await page
    .getByRole("combobox", { name: "Listening text size", exact: true })
    .selectOption("16");
  await page
    .getByRole("combobox", { name: "Sleep timer", exact: true })
    .selectOption("5");
  await shot(page, info, "settings");
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  await page.getByRole("button", { name: /Sleep timer, .* remaining/ }).click();
  await page
    .getByRole("button", { name: "Cancel sleep timer", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Playback speed", exact: true })
    .selectOption("1.5");
  await page
    .getByRole("button", { name: "Replay options", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Replay sentence at half speed", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.playbackRate),
    )
    .toBe(0.75);
  await expect
    .poll(
      () => page.locator("audio").evaluate((a: HTMLAudioElement) => a.paused),
      { timeout: 7000 },
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.playbackRate),
    )
    .toBe(1.5);
  await page
    .getByRole("button", { name: "Replay options", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Replay previous sentence", exact: true })
    .click();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page
    .getByRole("button", { name: "Replay options", exact: true })
    .click();
  // Back seeks and starts playback at 1.5×. Measure the position at play,
  // before the automation round trip can add another second of audio.
  const restart = await page
    .locator("audio")
    .evaluateHandle((audio: HTMLAudioElement) => {
      const sample = { seconds: Infinity };
      audio.addEventListener(
        "play",
        () => {
          sample.seconds = audio.currentTime;
        },
        { once: true },
      );
      return sample;
    });
  await page
    .getByRole("button", { name: "Back 10 seconds", exact: true })
    .click();
  await expect
    .poll(() => restart.evaluate((sample) => sample.seconds))
    .toBeLessThan(1);
  await restart.dispose();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.locator(".reading-word rt")).toHaveCount(0);
  await expect(page.locator(".reading-paper")).toHaveCSS(
    "--reading-font",
    "24px",
  );
  await shot(page, info, "night-reading");
  await page.getByRole("button", { name: "Back to reading library" }).click();
  // Back flushes progress before navigating. Reload only after the library
  // mounts and the QA shell restores its URL instead of the app's /reading.
  await expect(
    page.getByRole("heading", { name: "Reading", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/qa\/reading\.html$/);
  await page.reload();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page.locator(".reading-reader")).toHaveClass(/reading-night/);
  await expect(
    page.getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test(
  "study actions, empty search, " + "finished filter, archive and restore",
  async ({ page }, info) => {
    await page.goto("/qa/reading.html");
    await page
      .getByRole("textbox", { name: "Search reading library" })
      .fill("no-match-qa");
    await expect(
      page.getByText("No matching books", { exact: true }),
    ).toBeVisible();
    await shot(page, info, "empty-search");
    await page
      .getByRole("button", { name: "Clear search", exact: true })
      .click();
    await expect(
      page.getByRole("textbox", { name: "Search reading library" }),
    ).toHaveValue("");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainLookup).click();
    await page
      .getByRole("button", { name: "Learn this word", exact: true })
      .click();
    await expect(page.getByRole("dialog").getByRole("status")).toHaveText(
      "Added to Savi review.",
    );
    await shot(page, info, "study");
    await page.getByText("Export to Anki", { exact: true }).click();
    await page
      .getByRole("combobox", { name: "Card front", exact: true })
      .selectOption("word");
    await page.getByLabel("Anki deck", { exact: true }).fill("Savi QA Preview");
    await page
      .getByLabel("Original word audio on the back", { exact: true })
      .uncheck();
    await shot(page, info, "anki-options");
    await page
      .getByRole("button", { name: "Already know this word", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Read", exact: true }).click();
    await page.getByRole("button", { name: "Book contents" }).click();
    await page.getByLabel("Go to passage", { exact: true }).fill("60");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await page
      .getByRole("button", { name: "Mark book as finished", exact: true })
      .click();
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await page
      .getByRole("group", { name: "Reading status" })
      .getByRole("button", { name: "Finished", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: /雨上がりの散歩/ }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Reading status" })
        .getByRole("button", { name: "Finished", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await shot(page, info, "finished-library");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Archive book", exact: true })
      .click();
    await page.getByRole("button", { name: "Archived", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Restore to library", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Archived", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await shot(page, info, "archived-library");
    await page
      .getByRole("button", { name: "Restore to library", exact: true })
      .click();
    await page
      .getByRole("group", { name: "Reading status" })
      .getByRole("button", { name: "All", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: /雨上がりの散歩/ }),
    ).toBeVisible();
  },
);

test("import validation and subtitle formats retain readable text", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html");
  await openReadingImport(page);
  await page
    .getByLabel("Text or aligned transcript", { exact: true })
    .setInputFiles({
      name: "bad.json",
      mimeType: "application/json",
      buffer: Buffer.from("{broken"),
    });
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await shot(page, info, "import-error");
  await page
    .getByLabel("Text or aligned transcript", { exact: true })
    .setInputFiles({
      name: "qa.vtt",
      mimeType: "text/vtt",
      buffer: Buffer.from(
        "WEBVTT\n\n00:00.000 --> 00:02.000\n雨が止んだ。\n\n00:03.000 --> " +
          "00:05.000\n猫がいます。\n",
      ),
    });
  await page.getByLabel("Title", { exact: true }).fill("QA subtitle example");
  await page.getByLabel("Author", { exact: true }).fill("Savi original test");
  await shot(page, info, "import-ready");
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(
    page.getByRole("heading", { name: "QA subtitle example", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Add the audiobook on this device to listen.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "雨: look up", exact: true }),
  ).toBeVisible();
  await shot(page, info, "text-only");
});
