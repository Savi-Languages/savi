import {
  blockExternalRequests,
  activate,
  checkLayout,
} from "./review.testFixtures";
import { test, expect } from "@playwright/test";

test.beforeEach(blockExternalRequests);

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
