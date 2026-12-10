import {
  test,
  expect,
  type Page,
  type TestInfo,
  type Locator,
} from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // Fail closed: fixtures cannot contact a real account/provider if an API path
  // accidentally escapes the in-memory client.
  await page.route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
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

test(
  "episode review works with touch, expanded details and saved " +
    "preferences",
  async ({ page }, info) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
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
    await expect(
      page.getByRole("complementary", { name: "Word definition" }),
    ).toContainText("discipline");
    await page
      .getByRole("complementary", { name: "Word definition" })
      .scrollIntoViewIfNeeded();
    await expect(
      page.getByRole("heading", { name: "Kanji breakdown" }),
    ).toBeVisible();
    await activate(page.getByText("RTK story", { exact: true }), info);
    await expect(
      page.getByText("A sample RTK memory aid, shown only when expanded."),
    ).toBeVisible();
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
    await page
      .getByRole("heading", { name: "Screenshot", exact: true })
      .scrollIntoViewIfNeeded();
    await checkLayout(page, info, "screenshot");
    await page
      .getByRole("heading", { name: "Sentence reading", exact: true })
      .scrollIntoViewIfNeeded();
    await checkLayout(page, info, "sentence-reading");
    await activate(
      page.getByRole("button", { name: /AI prompt & teaching preferences/ }),
      info,
    );
    await page
      .getByRole("textbox", { name: "Teaching preferences", exact: true })
      .fill("Use concise English.");
    await activate(
      page.getByRole("button", { name: "Regenerate explanation" }),
      info,
    );
    await expect(page.getByText(/Explanation updated/)).toBeVisible();
    await activate(
      page.getByText("Full AI prompt · read-only", { exact: true }),
      info,
    );
    await expect(
      page.getByRole("textbox", { name: "Full AI prompt", exact: true }),
    ).toHaveAttribute("readonly", "");
    await checkLayout(page, info, "prompt");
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
      page.getByRole("heading", { name: "Episode complete" }),
    ).toBeVisible();
    await checkLayout(page, info, "complete");
    await activate(
      page.getByRole("button", { name: "Choose another episode" }),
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
  await page.goto("/qa/?ai=slow");
  await activate(
    page.getByRole("button", { name: "Antihero", exact: true }),
    info,
  );
  await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
  await activate(
    page.getByRole("button", { name: "Show answer", exact: true }),
    info,
  );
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
  await activate(
    page.getByRole("button", { name: "Regenerate explanation" }),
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
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toHaveAccessibleName(/1 item ready/);
    await activate(page.getByRole("button", { name: "Sync now" }), info);
    await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
    await expect(
      page.getByRole("heading", { name: "秩序", exact: true }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await activate(page.getByRole("button", { name: /I remembered it/ }), info);
    await expect(
      page.getByRole("heading", { name: "Episode complete" }),
    ).toBeVisible();
    await activate(
      page.getByRole("button", { name: "Choose another episode" }),
      info,
    );
    const episode = page.getByRole("button", { name: /Review Antihero/ });
    await expect(episode).toHaveCount(0);
    await activate(page.getByRole("button", { name: "All saved" }), info);
    await expect(episode).toBeDisabled();
    await expect(episode).toContainText("Next review");
    await checkLayout(page, info, "waiting-until-due");
    await activate(
      page.getByRole("button", { name: "Ready", exact: true }),
      info,
    );
    await page.clock.fastForward(615000);
    await expect(episode).toBeEnabled();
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

test("the review menu renders every option in one card style", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/qa/?surface=menu");
  const options = page.getByRole("list").getByRole("button");
  await expect(options).toHaveText([/Review by episode/, /Flashcards/]);
  // One class list across the three cards, an inline SVG icon in each, and no
  // emoji — emoji render with a different font on each webview we ship on.
  expect(
    new Set(await options.evaluateAll((els) => els.map((el) => el.className)))
      .size,
  ).toBe(1);
  for (const option of await options.all()) {
    await expect(option.locator("svg[aria-hidden]")).toHaveCount(1);
    expect(await option.textContent()).not.toMatch(
      /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u,
    );
  }
  await checkLayout(page, info, "review-menu");
  expect(errors).toEqual([]);
});

test("first-run audio terms and both decisions fit the screen", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=consent");
  await expect(
    page.getByRole("heading", { name: "How Savi uses audio" }),
  ).toBeVisible();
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
  await page.screenshot({
    path: info.outputPath("player.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Player settings" }).click();
  const actions = page.getByRole("region", { name: "Episode actions" });
  for (const name of ["Study report", "Choose capture"]) {
    const control = actions.getByRole("button", { name, exact: true });
    await expect(control).toBeVisible();
    await expect(control.locator("svg[aria-hidden]"), name).toHaveCount(1);
  }
  // This fixture has one line starting at zero. Neither skip can move
  // anywhere until playback has advanced enough to restart that line.
  await expect(page.getByRole("button", { name: "Next line" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Previous line" }),
  ).toBeDisabled();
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
