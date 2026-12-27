import {
  test,
  expect,
  type Page,
  type TestInfo,
  type Locator,
} from "@playwright/test";
import { servePlayerAudio, usesPlayerAudio } from "./playerAudio";

test.beforeEach(async ({ page }) => {
  // Fail closed: fixtures cannot contact a real account/provider if an API path
  // accidentally escapes the in-memory client.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (usesPlayerAudio(url)) return servePlayerAudio(route);
    return route.continue();
  });
});

async function activate(control: Locator, info: TestInfo) {
  if (info.project.use.hasTouch) await control.tap();
  else await control.click();
}

async function checkLayout(page: Page, info: TestInfo, name: string) {
  await page.screenshot({
    path: info.outputPath(`${name}.png`),
    fullPage: true,
  });
  const overflow = await page.locator("main").evaluate((main) =>
    Array.from(main.querySelectorAll<HTMLElement>("*"))
      .filter((el) => {
        if (!el.getClientRects().length || el.closest("textarea")) return false;
        const box = el.getBoundingClientRect();
        const parent = main.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < parent.left - 1 || box.right > parent.right + 1)
        );
      })
      .map((el) => `${el.tagName}: ${el.textContent?.slice(0, 60)}`),
  );
  expect(overflow, `${name}: content should fit the viewport`).toEqual([]);
  if (info.project.use.hasTouch) {
    const small = await page
      .locator(
        'main button:not([aria-label^="Look up "]), main summary, main ' +
          "label:has(input[type=checkbox])",
      )
      .evaluateAll((elements) =>
        elements
          .filter(
            (el) =>
              el.checkVisibility() && el.getBoundingClientRect().height < 44,
          )
          .map((el) => el.textContent?.slice(0, 60)),
      );
    expect(small, `${name}: touch controls need 44px hit areas`).toEqual([]);
    for (const input of await page
      .locator(
        "main textarea:not([readonly]), main input:not([type=checkbox]), " +
          "main select",
      )
      .all()) {
      if (await input.isVisible())
        expect(
          await input.evaluate((el) =>
            parseFloat(getComputedStyle(el).fontSize),
          ),
        ).toBeGreaterThanOrEqual(16);
    }
  }
}

test("a new untimed Spotify target keeps its source and can be rated", async ({
  page,
}, info) => {
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const press = (name: string | RegExp) => activate(button(name), info);
  await page.goto("/qa/?surface=spotify");
  await press("Synthetic artist");
  await press(/Review Synthetic artist, Synthetic song/);
  await press("Show answer");
  await press("Other words I don’t know");
  await activate(page.getByRole("checkbox", { name: "秩序" }), info);
  await press("Add 1 to this session");
  await expect(page.getByText("Item 1 of 2", { exact: true })).toBeVisible();
  await press("Close Other words");
  await press(/Review again soon/);
  await expect(
    page.getByRole("heading", { name: "秩序", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/no timestamps for line replay/)).toBeVisible();
  await expect(button(/Play episode audio/)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open song in Spotify" }),
  ).toHaveAttribute(
    "href",
    "https://open.spotify.com/track/1234567890123456789012",
  );
  await press("I already know this");
  const done = page.getByRole("heading", { name: "Session complete" });
  await expect(done).toBeVisible();
  await expect(
    page.getByText(/1 word reviewed · 1 already known/),
  ).toBeVisible();
  await press("Back to episodes");
  await press("Back to shows");
  await press("Synthetic podcast");
  await press(/Review Synthetic podcast, Synthetic episode, 1 item ready/);
  await expect(
    page.getByRole("link", { name: "Open episode in Spotify" }),
  ).toHaveAttribute(
    "href",
    "https://open.spotify.com/episode/abcdefghijklmnopqrstuv?t=852",
  );
  await press("Skip for now");
  await expect(done).toBeVisible();
  await expect(page.getByText(/0 words reviewed · 1 skipped/)).toBeVisible();
});

test(
  "episode review works with touch, expanded details and saved " +
    "preferences",
  async ({ page }, info) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(window, "speechSynthesis", { value: null });
    });
    await page.goto("/qa/");
    await activate(
      page.getByRole("button", { name: "Antihero", exact: true }),
      info,
    );
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toBeVisible();
    await checkLayout(page, info, "episodes");
    await activate(page.getByText("Review preferences", { exact: true }), info);
    await page.getByLabel("New hover items per day").selectOption("10");
    await expect(page.getByLabel("New hover items per day")).toHaveValue("10");
    await checkLayout(page, info, "preferences");
    await activate(page.getByText("Card display", { exact: true }), info);
    await page.getByLabel("Kanji and mnemonics", { exact: true }).check();
    await page.getByLabel("Example sentences", { exact: true }).check();
    await page.getByLabel("Meaning and usage", { exact: true }).check();
    await checkLayout(page, info, "display-options");
    await page
      .getByRole("dialog", { name: "Card display" })
      .getByRole("button", { name: "Done", exact: true })
      .click();

    await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
    await expect(
      page.getByRole("button", { name: "I already know this" }),
    ).toBeVisible();
    await checkLayout(page, info, "question");
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await activate(
      page.getByRole("button", { name: /Play episode audio/ }),
      info,
    );
    await expect(page.getByText(/This line has no saved audio/)).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Look up 秩序", exact: true }),
      info,
    );
    if (!info.project.use.hasTouch) await page.mouse.move(0, 0);
    const definition = page.getByRole("complementary", {
      name: "Word definition",
    });
    await expect(definition).toContainText("discipline");
    await definition.scrollIntoViewIfNeeded();
    const breakdown = definition.getByRole("region", {
      name: "Kanji breakdown",
    });
    await expect(breakdown.getByRole("heading")).toHaveText("Kanji breakdown");
    const order = breakdown.getByRole("article", { name: "秩", exact: true });
    const memory = order.getByText(
      "A sample RTK memory aid, shown only when expanded.",
    );
    await expect(memory).toBeHidden();
    await activate(order.getByText("RTK story", { exact: true }), info);
    await expect(memory).toBeVisible();
    await checkLayout(page, info, "definition");
    await activate(
      page.getByRole("button", { name: "Close word definition" }),
      info,
    );
    await activate(
      page.getByRole("button", {
        name: "Other words I don’t know",
        exact: true,
      }),
      info,
    );
    await activate(
      page.getByRole("checkbox", { name: "信用", exact: true }),
      info,
    );
    await page
      .getByRole("button", { name: "Add 1 to this session" })
      .scrollIntoViewIfNeeded();
    await checkLayout(page, info, "unknown-words");
    await activate(
      page.getByRole("button", { name: "Add 1 to this session" }),
      info,
    );
    await expect(page.getByText(/Saved to this episode/)).toBeVisible();
    await page.getByRole("button", { name: "Close Other words" }).click();
    await activate(page.getByRole("button", { name: "Card details" }), info);
    await page
      .getByRole("heading", { name: "Screenshot", exact: true })
      .scrollIntoViewIfNeeded();
    await checkLayout(page, info, "screenshot");
    await page
      .getByRole("heading", { name: "Sentence reading", exact: true })
      .scrollIntoViewIfNeeded();
    await checkLayout(page, info, "sentence-reading");
    const details = page.getByRole("dialog", { name: "Card details" });
    await details.getByRole("button", { name: "Ask a follow-up" }).click();
    const questions = page.getByRole("dialog", { name: "Ask a follow-up" });
    await questions.getByRole("button", { name: "How do I read it?" }).click();
    await expect(questions.getByRole("log")).toContainText("いちじるしい");
    await checkLayout(page, info, "follow-up");
    await questions
      .getByRole("button", { name: "Close Ask a follow-up" })
      .click();
    await details.getByRole("button", { name: "Close Card details" }).click();
    await activate(
      page.getByRole("button", { name: "I already know this" }),
      info,
    );
    await expect(
      page.getByRole("heading", { name: "信用", exact: true }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await activate(
      page.getByRole("button", { name: "Review again soon", exact: false }),
      info,
    );
    await expect(
      page.getByRole("heading", { name: "秩序", exact: true }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Skip for now", exact: true }),
      info,
    );
    await expect(
      page.getByRole("heading", { name: "Session complete" }),
    ).toBeVisible();
    await checkLayout(page, info, "complete");
    await activate(
      page.getByRole("button", { name: "Back to episodes" }),
      info,
    );
    await activate(page.getByRole("button", { name: "Back to shows" }), info);
    await activate(page.getByRole("button", { name: /^A show with/ }), info);
    await activate(
      page.getByRole("button", { name: /Review A show with/ }),
      info,
    );
    await checkLayout(page, info, "long-title");
    expect(errors).toEqual([]);
  },
);

test(
  "long titles and revealed Japanese " + "remain usable with larger text",
  async ({ page }, info) => {
    await page.goto("/qa/");
    await activate(
      page.getByRole("button", { name: "Antihero", exact: true }),
      info,
    );
    await page.addStyleTag({ content: "html { font-size: 20px; }" });
    await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await checkLayout(page, info, "larger-text");
  },
);

test("Netflix history preview reports an incomplete date", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=import");
  await page
    .getByLabel("Netflix profile", { exact: true })
    .fill("Sample profile");
  await page.getByLabel("Viewing activity CSV").setInputFiles({
    name: "activity.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title,Date\nMissing year,9/1/"),
  });
  await activate(page.getByRole("button", { name: "Preview import" }), info);
  await expect(page.getByRole("alert")).toContainText("Row 2: Invalid date");
});

test("Netflix history form and grouped episode estimates fit a phone", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=import");
  await page
    .getByLabel("Netflix profile", { exact: true })
    .fill("Sample profile");
  await checkLayout(page, info, "netflix-form");
  await activate(
    page.getByRole("button", { name: /Antihero.*2 viewing records/ }),
    info,
  );
  await page
    .getByRole("spinbutton", { name: "Runtime in minutes", exact: true })
    .first()
    .scrollIntoViewIfNeeded();
  await checkLayout(page, info, "netflix-expanded");
  await page
    .getByRole("spinbutton", { name: "Estimate per episode (minutes)" })
    .fill("54");
  await activate(
    page.getByRole("button", { name: "Apply estimate to 2 episodes" }),
    info,
  );
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(2);
  await page.getByLabel("Needs review only", { exact: true }).check();
  await expect(page.getByText("No shows match this filter.")).toBeVisible();
});

test("target-word preparation and refresh fit a phone", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=targets");
  await expect(
    page.getByRole("button", { name: "Refresh words", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("いちじるしい", { exact: true })).toBeVisible();
  await expect(page.getByText(/^1 word ·/)).toBeVisible();
  await checkLayout(page, info, "target-words");
  await activate(
    page.getByRole("button", { name: "Refresh words", exact: true }),
    info,
  );
  await expect(page.getByText("いちじるしい", { exact: true })).toBeVisible();
});

test("AI generation and regeneration show a visible loading indicator", async ({
  page,
}, info) => {
  await page.clock.install();
  await page.goto("/qa/?surface=savedDetails&ai=slow");
  await activate(page.getByRole("button", { name: /^著しい/ }).first(), info);
  await activate(page.getByRole("button", { name: "Card details" }), info);
  const progress = page
    .getByRole("status")
    .filter({ hasText: "AI is generating" });
  const generate = page.getByRole("button", {
    name: "Generate explanation with AI",
    exact: true,
  });
  await expect(generate).toBeVisible();
  await generate.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-ready-to-generate");
  await activate(generate, info);
  await expect(progress).toBeVisible();
  await progress.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-generating");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(progress.locator("[aria-hidden=true]")).toHaveCSS(
    "animation-name",
    "none",
  );
  await page.clock.fastForward(15000);
  await expect(progress).toHaveCount(0);
  await expect(page.getByText(/Explanation generated/)).toBeVisible();
  const quickRegenerate = page.getByRole("button", {
    name: "Regenerate explanation with AI",
    exact: true,
  });
  await quickRegenerate.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "explanation-action-collapsed");
  await activate(quickRegenerate, info);
  await expect(
    page.getByRole("textbox", { name: "Teaching preferences", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "AI is regenerating" }),
  ).toBeVisible();
  await page.clock.fastForward(15000);
  await expect(page.getByText(/Explanation updated/)).toBeVisible();
  await activate(
    page.getByRole("button", { name: /AI prompt & teaching preferences/ }),
    info,
  );
  await page
    .getByRole("textbox", { name: "Teaching preferences", exact: true })
    .fill("Use concise English.");
  await activate(
    page.getByRole("button", { name: "Regenerate explanation", exact: true }),
    info,
  );
  const regeneration = page
    .getByRole("status")
    .filter({ hasText: "AI is regenerating" });
  await expect(regeneration).toBeVisible();
  await regeneration.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-regenerating");
  await page.clock.fastForward(15000);
  await expect(regeneration).toHaveCount(0);
  await expect(page.getByText(/Explanation updated/)).toBeVisible();
  await activate(
    page.getByText("Full AI prompt · read-only", { exact: true }),
    info,
  );
  await expect(
    page.getByRole("textbox", { name: "Full AI prompt", exact: true }),
  ).toHaveAttribute("readonly", "");
});

test(
  "remembered cards stay out of " + "episode review until their due time",
  async ({ page }, info) => {
    await page.clock.install();
    await page.goto("/qa/");
    await activate(
      page.getByRole("button", { name: "Antihero", exact: true }),
      info,
    );
    await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await activate(page.getByRole("button", { name: /I remembered it/ }), info);
    await expect(
      page.getByRole("heading", { name: "秩序", exact: true }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Back to episodes" }),
      info,
    );
    const episode = page.getByRole("button", { name: /Review Antihero/ });
    await expect(episode).toHaveAccessibleName(/1 item ready/);
    await activate(page.getByRole("button", { name: "Sync now" }), info);
    await activate(episode, info);
    await expect(
      page.getByRole("heading", { name: "秩序", exact: true }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await activate(page.getByRole("button", { name: /I remembered it/ }), info);
    await expect(
      page.getByRole("heading", { name: "Session complete" }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Back to episodes" }),
      info,
    );
    await expect(episode).toHaveAccessibleName(/0 items ready/);
    await expect(episode).toBeDisabled();
    await expect(episode).toContainText("Next review");
    await checkLayout(page, info, "waiting-until-due");
    await page.clock.fastForward(615000);
    await expect(episode).toBeEnabled();
    await expect(episode).toHaveAccessibleName(/2 items ready/);
  },
);

test(
  "extra discoveries show opt-in, " + "pending and ranked source evidence",
  async ({ page }, info) => {
    await page.goto("/qa/?discover=1");
    await activate(page.getByText("Review preferences", { exact: true }), info);
    await page
      .getByRole("checkbox", { name: /Find extra words when I open/ })
      .check();
    await expect(page.getByText(/AI is comparing the episode/)).toBeVisible();
    await checkLayout(page, info, "discovering");
    await expect(page.getByText("1 extra item saved")).toBeVisible();
    await activate(
      page.getByText("See ranked picks and frequency evidence"),
      info,
    );
    await expect(page.getByText("1. 信用", { exact: true })).toBeVisible();
    await expect(page.getByText(/Newspaper rank band 1001–1500/)).toBeVisible();
    await page.getByText("1. 信用", { exact: true }).scrollIntoViewIfNeeded();
    await checkLayout(page, info, "discovered");
  },
);

test("recall ranges expose exact counts by keyboard and touch", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=menu");
  const chart = page.getByRole("region", { name: "Estimated word recall" });
  const toggle = chart.getByText("View recall ranges", { exact: true });
  const table = chart.getByRole("table");
  await expect(toggle).toBeVisible();
  await expect(table).toHaveCount(0);
  await toggle.focus();
  await toggle.press("Enter");
  await expect(table.getByRole("row")).toHaveCount(3);
  const expectedRows = [
    ["50%–100%", "5"],
    ["0%–50%", "2"],
  ];
  for (const [range, count] of expectedRows) {
    const row = table.getByRole("row").filter({
      has: page.getByRole("rowheader", { name: range, exact: true }),
    });
    await expect(row.getByRole("cell")).toHaveText(count);
  }
  await activate(toggle, info);
  await expect(table).toHaveCount(0);
});

test("Review opens mixed practice directly with an episode choice", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/qa/?surface=menu");
  await expect(
    page.getByRole("button", { name: "Start review", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Review options" }).click();
  await expect(page.getByLabel("Session size")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: /^Review by episode/ }),
  ).toBeVisible();
  await expect(page.getByText("Flashcards")).toHaveCount(0);
  await checkLayout(page, info, "review-menu");
  expect(errors).toEqual([]);
});

test("first-run audio terms and both decisions fit the screen", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=consent");
  await expect(
    page.getByRole("heading", { name: "Before you listen" }),
  ).toBeVisible();
  const allow = page.getByRole("button", {
    name: "Allow background listening",
  });
  await allow.scrollIntoViewIfNeeded();
  await expect(allow).toBeInViewport();
  const decline = page.getByRole("button", { name: "Decline and sign out" });
  await decline.scrollIntoViewIfNeeded();
  await expect(decline).toBeInViewport();
  await checkLayout(page, info, "capture-consent");
});

test("grouped captions keep flags outside the sentence", async ({ page }) => {
  await page.goto("/qa/?surface=player&grouped=1");
  const choices = page.getByRole("button", {
    name: "Flag a line at 0:00",
  });
  await expect(choices).toBeVisible();
  await expect(page.locator(".line-text .line-flag-button")).toHaveCount(0);
  const caption = page.locator(".line-text").first();
  await expect(caption).toHaveAttribute("lang", "ja");
  await expect(caption).toContainText("本当ですか？");
  await expect(page.locator(".line-flag-choices button")).toHaveCount(0);
  await choices.focus();
  await page.keyboard.press("Space");
  await expect(choices).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: "Flag line 1 for review" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Flag line 2 for review" }),
  ).toBeVisible();
  await choices.click();
  await expect(choices).toHaveAttribute("aria-expanded", "false");
  await choices.click();
  await expect(
    page.getByRole("button", { name: "Flag line 1 for review" }),
  ).toBeVisible();
});

test("the player draws its controls as icons, not glyphs", async ({
  page,
}, info) => {
  await page.route(
    /^http:\/\/127\.0\.0\.1:\d+\/v2\/episodes\/sample-ep2\/audio(\?.*)?$/,
    servePlayerAudio,
  );
  await page.goto("/qa/?surface=player");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  for (const name of [
    "Player settings",
    "Previous line",
    "Play",
    "Next line",
  ]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control.locator("svg[aria-hidden]"), name).toHaveCount(1);
    expect((await control.textContent())?.trim(), name).toBe("");
  }
  for (const control of [
    page.getByRole("button", { name: "Previous episode: S01E01 Episode 1" }),
    page.getByRole("button", { name: "Next episode: S01E03 Episode 3" }),
  ]) {
    await expect(control.locator("svg[aria-hidden]")).toHaveCount(1);
  }
  await page.screenshot({
    path: info.outputPath("player.png"),
    fullPage: true,
  });
  await expect(
    page.getByRole("button", { name: "Play from 0:00" }),
  ).toBeVisible();
  const previousLine = page.getByRole("button", { name: "Previous line" });
  const nextLine = page.getByRole("button", { name: "Next line" });
  const seek = page.getByRole("slider", { name: "Seek" });
  await expect(previousLine).toBeDisabled();
  await expect(nextLine).toBeEnabled();
  await activate(nextLine, info);
  await expect(seek).toHaveValue("600");
  await expect(nextLine).toBeDisabled();
  await expect(previousLine).toBeEnabled();
  await activate(previousLine, info);
  await expect(seek).toHaveValue("0");
  await activate(page.getByRole("button", { name: "Player settings" }), info);
  const settings = page.getByRole("dialog", { name: "Player settings" });
  const actions = settings.getByRole("region", { name: "Episode actions" });
  for (const name of ["Study report", "Choose capture"]) {
    const control = actions.getByRole("button", { name, exact: true });
    await expect(control).toBeVisible();
    await expect(control.locator("svg[aria-hidden]"), name).toHaveCount(1);
  }
});

/** A microphone that always works and always records enough to send. */
async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    const stream = { getTracks: () => [{ stop() {} }] };
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => stream },
    });
    class FakeRecorder {
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = () => true;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(4096)]) });
        this.onstop?.();
      }
    }
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder =
      FakeRecorder;
  });
}

test("the composer says it is transcribing until the words land", async ({
  page,
}, info) => {
  // The box looked exactly like idle while the transcript was on its way, so
  // the wait read as a failure.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fakeMicrophone(page);
  await page.goto("/qa/?surface=composer&holdTranscript");
  // One element held across the press: its accessible name changes from
  // "Hold to speak" to "Release to send" the moment it is pressed.
  const mic = await page
    .getByRole("button", { name: "Hold to speak" })
    .elementHandle();
  await mic!.dispatchEvent("mousedown");
  await mic!.dispatchEvent("mouseup");

  const box = page.getByRole("textbox");
  await expect(box).toHaveAttribute("aria-busy", "true");
  await expect(box).toHaveAttribute("readonly", "");
  await expect(
    page.getByRole("button", { name: "Transcribing" }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await checkLayout(page, info, "composer-transcribing");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("qa:transcript-ready")),
  );

  await expect(box).toHaveValue("Quiero comprar un martillo");
  await expect(box).toBeEditable();
  await checkLayout(page, info, "composer-editable");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await activate(page.getByRole("button", { name: "+ do" }), info);
  await expect(page.getByRole("textbox")).toHaveCount(2);
  await checkLayout(page, info, "composer-speech-and-action");
  expect(errors).toEqual([]);
});

test("a debrief that could not be written says so, with a retry", async ({
  page,
}, info) => {
  // An unusable reply was dropped as null: the waiting line vanished and the
  // screen just had less on it.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/qa/?surface=debrief");
  await expect(page.getByText("You met")).toBeVisible();
  await expect(page.getByText(/could not be written/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await checkLayout(page, info, "debrief-failed");
  expect(errors).toEqual([]);
});

test(
  "an open reading document exclusively " + "owns the bottom playback chrome",
  async ({ page }) => {
    await page.goto("/qa/?surface=reader-player-ownership");
    await expect(page.getByTestId("reading-audio-owner")).toBeVisible();
    await expect(page.getByLabel("Open the player")).toHaveCount(0);
    // The retained episode audio stays mounted so its identity and checkpoint
    // survive; only its competing compact controls are hidden.
    await expect(page.locator("audio")).toHaveCount(1);
  },
);

test("the player moves left and right through neighboring episodes", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=player");
  await expect(
    page.getByRole("heading", { name: "S01E02 Episode 2" }),
  ).toBeVisible();
  await expect(page.getByText("Episode 2 of 3", { exact: true })).toBeVisible();
  const header = page.getByRole("banner");
  const controls = header.getByRole("button");
  await expect(controls).toHaveCount(6);
  for (const control of await controls.all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  expect(
    await header.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);

  await page
    .getByRole("button", { name: "Next episode: S01E03 Episode 3" })
    .click();
  await expect(
    page.getByRole("heading", { name: "S01E03 Episode 3" }),
  ).toBeVisible();
  await expect(page.getByText("Episode 3 of 3", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "No next episode" }),
  ).toBeDisabled();

  await page
    .getByRole("button", { name: "Previous episode: S01E02 Episode 2" })
    .click();
  await page
    .getByRole("button", { name: "Previous episode: S01E01 Episode 1" })
    .click();
  await expect(
    page.getByRole("heading", { name: "S01E01 Episode 1" }),
  ).toBeVisible();
  await expect(page.getByText("Episode 1 of 3", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "No previous episode" }),
  ).toBeDisabled();
  await checkLayout(page, info, "player-episode-navigation");
});

test(
  "the definition play button stops " + "at the end of only that subtitle",
  async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/qa/?surface=player");
    const audio = page.locator("audio");
    await expect(audio).toHaveCount(1);
    await activate(
      page.getByRole("button", { name: "著しく", exact: true }),
      info,
    );
    const dialog = page.getByRole("dialog", { name: "著しく", exact: true });
    const playSubtitle = dialog.getByRole("button", {
      name: "Play sentence",
      exact: true,
    });
    await expect(playSubtitle).toBeVisible();
    // Dictionary data can replace the sheet contents while its offline result
    // is refreshed. Wait for that swap, then use the project's real mouse/touch
    // activation so media playback receives a trusted user gesture.
    await expect(dialog.getByText("著しい", { exact: true })).toBeVisible();
    const meanings = dialog.getByRole("region", {
      name: "Dictionary meanings",
    });
    await expect(meanings).toContainText("remarkable");
    await expect(
      dialog.getByText("いちじるしい", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("Looking up word…")).toHaveCount(0);
    await activate(playSubtitle, info);

    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0.1);
    await expect
      .poll(() => audio.evaluate((node) => (node as HTMLAudioElement).paused), {
        timeout: 4000,
      })
      .toBe(true);
    const stoppedAt = await audio.evaluate(
      (node) => (node as HTMLAudioElement).currentTime,
    );
    expect(stoppedAt).toBeGreaterThanOrEqual(1.15);
    expect(stoppedAt).toBeLessThanOrEqual(1.3);

    // The one-shot boundary must be cleared. Regular playback should continue
    // into the rest of the episode after the learner closes the definition.
    await dialog.getByRole("button", { name: "Close 著しく" }).click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(1.4);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    expect(errors).toEqual([]);
  },
);

test(
  "opening the dictionary lets the current subtitle finish, " + "then pauses",
  async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/qa/?surface=player");
    const audio = page.locator("audio");
    await expect(audio).toHaveCount(1);
    // Leave room for a real tap on a busy runner. Only slow this first
    // play. Keep the real media clock, seekable ranges and pause events.
    // Set the rate after metadata, before Play. Changing the rate
    // during WebKit's first playing event can stall its decoder.
    await expect
      .poll(() => audio.evaluate((el) => (el as HTMLAudioElement).readyState))
      .toBeGreaterThan(0);
    await audio.evaluate((node) => {
      (node as HTMLAudioElement).playbackRate = 0.5;
    });
    await activate(
      page.getByRole("button", { name: "Play", exact: true }),
      info,
    );
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0.025);

    await activate(
      page.getByRole("button", { name: "著しく", exact: true }),
      info,
    );
    const dialog = page.getByRole("dialog", { name: "著しく", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("著しい", { exact: true })).toBeVisible();
    await expect
      .poll(
        () =>
          audio.evaluate((node) => {
            const el = node as HTMLAudioElement;
            return el.paused && !el.seeking;
          }),
        { timeout: 8000 },
      )
      .toBe(true);
    // WebKit can report paused before its final correction seek lands.
    const position = () =>
      audio.evaluate((node) => {
        const el = node as HTMLAudioElement;
        const ranges = el.seekable;
        const seekable = Array.from(
          { length: ranges.length },
          (_, i) => ranges.start(i) <= 1.2 && ranges.end(i) >= 1.2,
        ).some(Boolean);
        return { stoppedAt: el.currentTime, seekable, seeking: el.seeking };
      });
    await expect
      .poll(async () => {
        const state = await position();
        return (
          !state.seeking &&
          (!state.seekable || Math.abs(state.stoppedAt - 1.2) <= 0.01)
        );
      })
      .toBe(true);
    const { stoppedAt, seekable } = await position();
    if (seekable) {
      expect(Math.abs(Math.round(stoppedAt * 1000) - 1200)).toBeLessThanOrEqual(
        10,
      );
    } else {
      expect(stoppedAt).toBeGreaterThanOrEqual(1.15);
      expect(stoppedAt).toBeLessThanOrEqual(1.3);
    }

    await audio.evaluate((node) => {
      (node as HTMLAudioElement).playbackRate = 1;
    });
    // Dismissing the sheet removes its temporary guard. The learner explicitly
    // chose to return to the episode, so ordinary Play can continue onward.
    await dialog.getByRole("button", { name: "Close 著しく" }).click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(1.4);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    expect(errors).toEqual([]);
  },
);

test(
  "the player translates full subtitle thoughts inline and in word " +
    "details",
  async ({ page }, info) => {
    await page.goto("/qa/?surface=player");
    const word = page.getByRole("button", { name: /^秩序/ });
    await expect(word).toBeVisible();

    // Word details translate the whole displayed thought even while persistent
    // inline translations are still off.
    await activate(word, info);
    const definition = page.getByRole("dialog", { name: "秩序", exact: true });
    // Words in the sentence are separate controls. Verify the whole quote.
    const quote = definition.locator(".reading-quote");
    await expect(quote).toBeVisible();
    await expect(quote).toHaveText(
      "弁護士の信用と秩序を著しく低下させたんだぞ。",
    );
    const translation = definition.getByRole("region", {
      name: "Sentence translation",
    });
    await expect(
      translation.getByText(
        "You significantly undermined the trust and order of the legal " +
          "profession.",
        { exact: true },
      ),
    ).toBeVisible();
    await definition.getByRole("button", { name: "Close 秩序" }).click();

    const openTranscriptDisplay = async () => {
      await activate(
        page.getByRole("button", { name: "Player settings" }),
        info,
      );
      const settings = page.getByRole("dialog", { name: "Player settings" });
      await activate(
        settings.getByText("Transcript display", { exact: true }),
        info,
      );
      return settings;
    };
    const settings = await openTranscriptDisplay();
    const toggle = settings.getByRole("switch", { name: "Show translations" });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await activate(
      settings.getByRole("button", { name: "Close Player settings" }),
      info,
    );
    await expect(
      page.getByText(
        "You significantly undermined the trust and order of the legal " +
          "profession.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("player-translations.png"),
      fullPage: true,
    });
    expect(
      await page
        .locator("main")
        .evaluate((main) => main.scrollWidth <= main.clientWidth + 1),
    ).toBe(true);
    await page.reload();
    const restored = await openTranscriptDisplay();
    await expect(
      restored.getByRole("switch", { name: "Show translations" }),
    ).toBeChecked();
  },
);

function savedPosition(page: Page, id: string, user = "qa-account") {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw).positionMs;
  }, `savi.pos.u:${user}:ingest:${id}`);
}

test(
  "the first resumable seconds are checkpointed before the five-second " +
    "throttle",
  async ({ page }) => {
    await page.goto("/qa/?surface=player");
    expect(await savedPosition(page, "sample-ep2")).toBeNull();

    await page.getByRole("button", { name: "Play", exact: true }).click();
    const audio = page.locator("audio");
    await expect
      .poll(
        () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
        { timeout: 6000 },
      )
      .toBeGreaterThan(3.1);
    await expect
      .poll(() => savedPosition(page, "sample-ep2"), { timeout: 1500 })
      .toBeGreaterThanOrEqual(3000);
    expect(await savedPosition(page, "sample-ep2")).toBeLessThan(5000);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  },
);

test(
  "current audio survives a fresh app " + "load and stays on the home surface",
  async ({ page }) => {
    await page.goto("/qa/?surface=current-audio&seed=1");
    await expect(page.getByLabel("Open the player")).toContainText(
      "The episode that stays",
    );
    await expect(page.getByLabel("Open the player")).toContainText(
      "0:13 / 0:30",
    );
    expect(await savedPosition(page, "sample-current")).toBe(12500);
    expect(
      await savedPosition(page, "sample-current", "startup-token-race"),
    ).toBeNull();

    // A second navigation creates a fresh JS process while preserving the
    // browser/app local storage, matching tomorrow's app relaunch.
    await page.goto("/qa/?surface=current-audio");
    expect(await savedPosition(page, "sample-current")).toBe(12500);
    const current = page.getByLabel("Open the player");
    await expect(current).toContainText("The episode that stays");
    await expect(current).toContainText("0:13 / 0:30");
    await expect(
      page.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();

    // Prove that the media clock resumes from the stored checkpoint.
    const resumed = page.locator("audio");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(
        () => resumed.evaluate((a) => (a as HTMLAudioElement).currentTime),
        { timeout: 5000 },
      )
      .toBeGreaterThan(12.6);
    await page.getByRole("button", { name: "Pause", exact: true }).click();

    // Start the independent engagement and tracking checks from zero.
    await page.goto("/qa/?surface=current-audio&seed=tracking");
    await expect(current).toContainText("The episode that stays");
    await expect(current).toContainText("0:00 / 0:30");

    const dock = page.getByTestId("now-playing-dock");
    await expect(dock).toBeVisible();
    const layout = await page.locator("main").evaluate(
      (main, dockElement) => {
        const mainBox = main.getBoundingClientRect();
        const dockBox = (dockElement as HTMLElement).getBoundingClientRect();
        return {
          dockPosition: getComputedStyle(dockElement as HTMLElement).position,
          mainBottom: mainBox.bottom,
          dockTop: dockBox.top,
        };
      },
      await dock.elementHandle(),
    );
    expect(layout.dockPosition).not.toBe("fixed");
    expect(layout.mainBottom).toBeLessThanOrEqual(layout.dockTop + 1);

    const audio = page.locator("audio");
    await audio.evaluate((node) =>
      node.setAttribute("data-qa-instance", "persistent"),
    );
    await page.getByRole("button", { name: "Stats", exact: true }).click();
    await expect(dock).toBeVisible();
    await expect(audio).toHaveCount(1);
    await expect(audio).toHaveAttribute("data-qa-instance", "persistent");

    // Navigation minimizes this same PlayerView instead of unmounting it. Its
    // playback tracker and engagement clock must therefore keep owning the
    // audio, not merely leave an untracked native/browser element making noise.
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  __saviQaActivity?: {
                    heard: Array<{ episodeId: string; mediaTimeMs: number }>;
                  };
                }
              ).__saviQaActivity?.heard.filter(
                (row) =>
                  row.episodeId === "sample-current" &&
                  row.mediaTimeMs >= 0 &&
                  row.mediaTimeMs < 6000,
              ).length ?? 0,
          ),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    // Wait for actual playback, including on a slow or buffering device.
    // A connected device should flush without another online event.
    await expect
      .poll(
        () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
        { timeout: 15000 },
      )
      .toBeGreaterThan(6);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  __saviQaActivity?: {
                    sessions: Array<{
                      kind?: string;
                      source?: string;
                      engagedMs?: number;
                    }>;
                  };
                }
              ).__saviQaActivity?.sessions.length ?? 0,
          ),
        { timeout: 3000 },
      )
      .toBeGreaterThan(0);
    const activity = await page.evaluate(
      () =>
        (
          window as Window & {
            __saviQaActivity?: {
              sessions: Array<{
                kind?: string;
                source?: string;
                engagedMs?: number;
              }>;
            };
          }
        ).__saviQaActivity?.sessions ?? [],
    );
    expect(activity).toContainEqual(
      expect.objectContaining({
        kind: "relisten",
        source: "relisten:sample-current",
        engagedMs: expect.any(Number),
      }),
    );
    const relisten = activity.find(
      (session) => session.source === "relisten:sample-current",
    );
    expect(relisten?.engagedMs).toBeGreaterThanOrEqual(5000);

    // With no second library item, completion loops the same recording rather
    // than leaving the player stopped at its end.
    await audio.evaluate((node) =>
      (node as HTMLAudioElement).dispatchEvent(new Event("ended")),
    );
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeLessThan(2);

    await page.getByRole("button", { name: "Close the player" }).click();
    await page.goto("/qa/?surface=current-audio");
    await expect(page.getByLabel("Open the player")).toHaveCount(0);
  },
);

test(
  "a show finale keeps playing into " + "the next show and wraps the library",
  async ({ page }) => {
    await page.goto("/qa/?surface=continuous-audio&seed=1");
    const dock = page.getByLabel("Open the player");
    await expect(dock).toContainText("S01E02 Finale");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    async function finishCurrentEpisode() {
      const audio = page.locator("audio");
      await expect(audio).toHaveCount(1);
      await expect
        .poll(() =>
          audio.evaluate((node) => (node as HTMLAudioElement).duration),
        )
        .toBeGreaterThan(1);
      await audio.evaluate((node) => {
        const player = node as HTMLAudioElement;
        player.currentTime = player.duration;
        // Chromium's mobile emulation can asynchronously undo a near-end seek
        // while media is playing. Dispatch the browser's real completion event
        // after moving the clock to the end; WebKit also covers natural EOF.
        player.dispatchEvent(new Event("ended"));
      });
    }

    await finishCurrentEpisode();
    await expect(dock).toContainText("S01E01 Next show", { timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();

    await finishCurrentEpisode();
    await expect(dock).toContainText("S01E01 First", { timeout: 5000 });
    await expect(
      page.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
  },
);

test("the app shell responds to changes in the top safe area", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Inset override requires CDP");
  await page.goto("/qa/");
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  const top = async () => (await main.boundingBox())?.y;
  expect(await top()).toBe(0);
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const inset of [36, 0]) {
      await cdp.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { top: inset },
      });
      await expect.poll(top).toBe(inset);
    }
  } finally {
    await cdp.detach();
  }
});

test("the mini player leaves the Takes rebuild button clear", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=takes");
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  await activate(button("Player settings"), info);
  await activate(button("Choose capture"), info);
  await activate(page.getByRole("checkbox").first(), info);
  const rebuild = button("Rebuild episode");
  const reopen = button("Open the player");
  await expect(rebuild).toBeEnabled();
  await expect(reopen).toBeInViewport();
  // On short landscape screens the capture list scrolls inside its pane.
  await rebuild.scrollIntoViewIfNeeded();
  await expect(rebuild).toBeInViewport({ ratio: 1 });
  const action = await rebuild.boundingBox();
  const player = await reopen.boundingBox();
  if (!action || !player) throw Error("Missing Takes controls");
  expect(action.y + action.height).toBeLessThanOrEqual(player.y);
  const audio = page.locator("audio:not(.take-audio)");
  await audio.evaluate((node) => node.setAttribute("data-before-rebuild", "1"));
  await activate(rebuild, info);
  const confirmation = page.getByRole("dialog", { name: "Rebuild episode" });
  await expect(confirmation).toBeVisible();
  await expect(audio).toHaveAttribute("data-before-rebuild", "1");
  await activate(
    confirmation.getByRole("button", { name: "Rebuild", exact: true }),
    info,
  );
  await expect(
    page.getByText("Rebuilt with 2 lines.", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-before-rebuild]")).toHaveCount(0);
  await activate(reopen, info);
  await expect(button("Player settings")).toBeVisible();
});

test(
  "keeps grading and navigation " +
    "available during a review " +
    "translation",
  async ({ page }) => {
    await page.goto("/qa/?reviewTranslation=hold");
    await page.getByRole("button", { name: "Antihero", exact: true }).click();
    await page.getByRole("button", { name: /Review Antihero/ }).click();
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(page.getByText("Translating…", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /I remembered it/ }),
    ).toBeEnabled();
    const input = await page.evaluate(() =>
      JSON.parse(document.body.dataset.reviewTranslation!),
    );
    expect(input.text).toBe("著しい");
    expect(input.context).toContain("君たちのしたことは");
    expect(input.context).toContain("…ですよね？");
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(
      page.getByRole("heading", { name: "What does this line " + "mean?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show answer" }).click();
    await expect(
      page.getByText("Is that true?", { exact: true }),
    ).toBeVisible();
    const second = await page.evaluate(() =>
      JSON.parse(document.body.dataset.reviewTranslation!),
    );
    expect(second).toMatchObject({
      text: "本当ですか？",
      mode: "sentence",
      context: "そうなんです。\n本当ですか？",
    });
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa:release-translation")),
    );
    await expect(page.locator("body")).toHaveAttribute(
      "data-review-translation-done",
      "1",
    );
    await expect(
      page.getByText("Is that true?", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("striking", { exact: true })).toHaveCount(0);
  },
);

test("lets the learner retry a failed word gloss in episode review", async ({
  page,
}) => {
  await page.goto("/qa/?reviewTranslation=retry");
  await page.getByRole("button", { name: "Antihero", exact: true }).click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  const retry = page.getByRole("button", { name: "Retry translation" });
  await expect(retry).toBeVisible();
  await expect(
    page.getByText("Machine translation", { exact: true }),
  ).toHaveCount(0);
  await retry.click();
  await expect(page.getByText("striking", { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
});
