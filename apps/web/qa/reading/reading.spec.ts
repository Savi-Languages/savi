import { catLookup, rainLookup } from "../readingLookups";
import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";
import { waitForAudioProgress } from "../audioProgress";
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket(
    (url) => url.hostname === "127.0.0.1",
    (ws) => ws.close(),
  );
});
test(
  "reading library, dictionary, playback and persistent resume fit the " +
    "viewport",
  async ({ page }) => {
    test.slow();
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await expect(
      page.getByRole("heading", { name: "雨上がりの散歩" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", rainLookup).click();
    await expect(
      page.getByRole("dialog", { name: "雨", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("listitem").filter({ hasText: /^rain$/ }),
    ).toBeVisible();
    await page.getByText("Choose a word or phrase").click();
    await page.getByRole("button", { name: "Translate selection" }).click();
    await expect(
      page
        .getByRole("status", { name: "Selection translation" })
        .locator(".reader-phrase-meaning p")
        .first(),
    ).toHaveText("rain");
    await page
      .getByRole("dialog", { name: "Select a phrase" })
      .getByRole("button", { name: "Close Select a phrase", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "雨", exact: true })
      .getByRole("button", { name: "Close 雨", exact: true })
      .click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page.getByText("Listening", { exact: true }).click();
    await page.getByLabel("Pause after each sentence").check();
    await page.getByLabel("Night reading").check();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await waitForAudioProgress(page.locator("audio"));
    // Listen through both passages. A fast first passage can already be
    // paused by the time a remote WebKit client inspects the Play button.
    await expect(
      page.getByRole("button", {
        name: "Continue to next sentence",
        exact: true,
      }),
    ).toBeVisible({ timeout: 7000 });
    const stopped = await page
      .locator("audio")
      .evaluate((el: HTMLAudioElement) => ({
        paused: el.paused,
        time: el.currentTime,
      }));
    expect(stopped.paused).toBe(true);
    expect(stopped.time).toBeCloseTo(3.2, 1);
    await page
      .getByRole("button", { name: "Continue to next sentence", exact: true })
      .click();
    await expect
      .poll(
        () =>
          page
            .locator("audio")
            .evaluate((el: HTMLAudioElement) =>
              el.paused ? el.currentTime : -1,
            ),
        { timeout: 8000 },
      )
      .toBeCloseTo(7.2, 1);
    await page
      .getByRole("button", { name: "Open passage 2", exact: true })
      .click();
    const passageSheet = page.getByRole("dialog", {
      name: "Passage 2",
      exact: true,
    });
    await passageSheet
      .getByRole("button", { name: "Save passage", exact: true })
      .click();
    await expect(
      passageSheet.getByRole("button", { name: "Remove saved passage" }),
    ).toHaveAttribute("aria-pressed", "true");
    await passageSheet
      .getByRole("button", { name: "Close Passage 2", exact: true })
      .click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Book contents" }).click();
    await page.getByLabel("Go to passage", { exact: true }).fill("25");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Open passage 25" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await expect(
      page.getByRole("heading", { name: "Library", exact: true }),
    ).toBeVisible();
    // Back commits locally before the background sync reaches the server.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("savi.qa.reading.remote")!)[0]
              .progress.sentence,
        ),
      )
      .toBe(24);
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await expect(
      page.getByRole("button", { name: "Open passage 25" }),
    ).toBeInViewport();
    await expect(page.locator(".reading-reader")).toHaveClass(/reading-night/);
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Book contents" }).click();
    await expect(page.getByLabel("Go to passage", { exact: true })).toHaveValue(
      "25",
    );
    const contents = page.getByRole("dialog", { name: "Book contents" });
    await contents.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(
      contents.getByRole("button", { name: /^Passage 2.*猫/ }),
    ).toBeVisible();
  },
);
test(
  "imports text without fabricated audio timing and exports unchanged " +
    "text",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await openBookImport(page);
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "Short.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("これは私の本です。\n猫がいます。"),
      });
    await page.getByRole("button", { name: "Add to my library" }).click();
    await expect(page.getByRole("heading", { name: "Short" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open passage 1", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Add the audiobook on this device to listen."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Play passage 1", exact: true }),
    ).toHaveCount(0);
  },
);

test(
  "word hold seeks without opening a dictionary; original story keeps " +
    "chapter navigation",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    const word = page
      .locator('[data-sentence="1"]')
      .getByRole("button", catLookup);
    await expect(
      page.getByRole("button", { name: "Play passage 2", exact: true }),
    ).toBeVisible();
    await page.waitForFunction(
      () =>
        (document.querySelector("audio")?.readyState ?? 0) >=
        HTMLMediaElement.HAVE_CURRENT_DATA,
    );
    await word.scrollIntoViewIfNeeded();
    await word.dispatchEvent("pointerdown", {
      button: 0,
      clientX: 20,
      clientY: 20,
    });
    await page.waitForTimeout(550);
    await word.dispatchEvent("pointerup");
    await word.dispatchEvent("click");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .locator("audio")
          .evaluate((el: HTMLAudioElement) => el.currentTime),
      )
      .toBeGreaterThan(4);
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await page
      .getByRole("button", { name: "Read an original Soak short story" })
      .click();
    await expect(
      page.getByRole("heading", { name: "雨の日の手紙", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Book contents", exact: true })
      .click();
    const contents = page.getByRole("dialog", { name: "Book contents" });
    await contents.getByText("Chapters", { exact: true }).click();
    await contents
      .getByRole("button", { name: "二 · 駅までの道", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "二 · 駅までの道", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await expect(
      page.getByRole("button", { name: /雨の日の手紙/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Read an original Soak short story",
      }),
    ).toHaveCount(0);
  },
);
