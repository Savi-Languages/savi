import { rainInPassage, rainLookup } from "../readingLookups";
import { openBookImport } from "../openBookImport";
import { test, expect, type Page, type TestInfo } from "@playwright/test";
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
  test.slow();
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(
    page.getByRole("heading", { name: "雨上がりの散歩", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await shot(page, info, "reader");
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Listening", { exact: true }).click();
  await page.getByLabel("Furigana", { exact: true }).uncheck();
  await page.getByLabel("Night reading", { exact: true }).check();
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
  const options = page.getByRole("button", {
    name: "Playback options",
    exact: true,
  });
  await options.click();
  await page.getByRole("button", { name: /^Sleep timer/ }).click();
  await page.getByRole("button", { name: "Cancel sleep timer" }).click();
  await options.click();
  await page
    .getByRole("group", { name: "Playback speed" })
    .getByRole("button", { name: "1.5×", exact: true })
    .click();
  const audio = page.locator("audio");
  await audio.evaluate((a: HTMLAudioElement) => {
    a.addEventListener(
      "playing",
      () => {
        a.dataset.replayRate = String(a.playbackRate);
        a.addEventListener(
          "pause",
          () => {
            a.dataset.replayStopped = String(a.currentTime);
          },
          { once: true },
        );
      },
      { once: true },
    );
  });
  await page
    .getByRole("button", { name: "Replay sentence at half speed", exact: true })
    .click();
  await expect(audio).toHaveAttribute("data-replay-rate", "0.75");
  // Observe the decoder's stop event. Remote browser round trips can take
  // longer than the clip itself while screenshots are being encoded.
  await expect(audio).toHaveAttribute("data-replay-stopped", /\d/, {
    timeout: 20_000,
  });
  expect(Number(await audio.getAttribute("data-replay-stopped"))).toBeCloseTo(
    3.2,
    1,
  );
  expect(await audio.evaluate((a: HTMLAudioElement) => a.paused)).toBe(true);
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.playbackRate),
    )
    .toBe(1.5);
  await page
    .getByRole("button", { name: "Playback options", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Replay previous sentence", exact: true })
    .click();
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThan(0.1);
  await audio.evaluate((a: HTMLAudioElement) => a.pause());
  await page
    .getByRole("button", { name: "Playback options", exact: true })
    .click();
  // WebKit delivers seeking asynchronously. By then the decoder can already
  // be playing at 1.5×. Record the requested offset at the actual click.
  const back = page.getByRole("button", {
    name: "Back 10 seconds",
    exact: true,
  });
  await back.evaluate((button) => {
    button.addEventListener(
      "click",
      () => {
        const audio = document.querySelector("audio")!;
        const clock = Object.getOwnPropertyDescriptor(
          HTMLMediaElement.prototype,
          "currentTime",
        )!;
        audio.dataset.rewindFrom = String(audio.currentTime);
        Object.defineProperty(audio, "currentTime", {
          configurable: true,
          get: () => clock.get!.call(audio),
          set: (seconds: number) => {
            Reflect.deleteProperty(audio, "currentTime");
            audio.dataset.rewindTarget = String(seconds);
            audio.addEventListener(
              "seeked",
              () => {
                audio.dataset.rewindLanded = "true";
              },
              { once: true },
            );
            clock.set!.call(audio, seconds);
          },
        });
      },
      { once: true, capture: true },
    );
  });
  await back.click();
  await expect(audio).toHaveAttribute("data-rewind-target", /\d/);
  const from = Number(await audio.getAttribute("data-rewind-from"));
  const target = Number(await audio.getAttribute("data-rewind-target"));
  expect(target).toBeCloseTo(Math.max(0, from - 10), 1);
  if (Math.abs(from - target) > 0.05)
    await expect(audio).toHaveAttribute("data-rewind-landed", "true");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.locator(".reading-word rt")).toHaveCount(0);
  await expect(page.locator(".reading-paper")).toHaveCSS(
    "--reading-font",
    "24px",
  );
  await shot(page, info, "night-reading");
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect(page.locator(".reading-reader")).toHaveClass(/reading-night/);
  await expect(page.locator(".reading-paper")).toHaveCSS(
    "--reading-font",
    "24px",
  );
  await expect(
    page.getByRole("button", { name: "Open passage 1", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Reader mode" })).toHaveCount(0);
  await expect(
    page
      .getByRole("group", { name: "Reading and listening" })
      .getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test(
  "study actions, empty search, " + "finished filter, archive and restore",
  async ({ page }, info) => {
    await page.goto("/qa/reading.html");
    await page
      .getByRole("searchbox", { name: "Search reading library" })
      .fill("no-match-qa");
    await expect(
      page.getByText("No matching books", { exact: true }),
    ).toBeVisible();
    await shot(page, info, "empty-search");
    await page
      .getByRole("button", { name: "Clear search", exact: true })
      .click();
    await expect(
      page.getByRole("searchbox", { name: "Search reading library" }),
    ).toHaveValue("");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", rainLookup).click();
    await page
      .getByRole("button", { name: "Learn this word", exact: true })
      .click();
    await expect(
      page.getByText("Added to Soak review.", { exact: true }),
    ).toHaveText("Added to Soak review.");
    await shot(page, info, "study");
    await expect(page.getByText("Export to Anki", { exact: true })).toHaveCount(
      0,
    );
    await page.getByText("Ask a follow-up").click();
    await shot(page, info, "follow-up");
    await page
      .getByRole("button", { name: "Mark as known", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Book options" }).click();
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
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page.getByText("Manage book", { exact: true }).click();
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
  await openBookImport(page);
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
  await expect(page.getByRole("button", rainInPassage)).toBeVisible();
  await shot(page, info, "text-only");
});
