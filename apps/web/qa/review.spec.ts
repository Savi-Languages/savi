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
  await page.route("**/*", (route) =>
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
              el.getClientRects().length &&
              el.getBoundingClientRect().height < 44,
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
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/qa/");
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toBeVisible();
    await checkLayout(page, info, "episodes");
    await activate(page.getByText("Review preferences", { exact: true }), info);
    await page.getByLabel("New hover items per day").selectOption("10");
    await expect(page.getByLabel("New hover items per day")).toHaveValue("10");
    await checkLayout(page, info, "preferences");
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
    await activate(page.getByText("Card display", { exact: true }), info);
    await page.getByLabel("Kanji and mnemonics", { exact: true }).check();
    await page.getByLabel("Example sentences", { exact: true }).check();
    await page.getByLabel("Meaning and usage", { exact: true }).check();
    await checkLayout(page, info, "display-options");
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
    await page.addStyleTag({ content: "html { font-size: 20px; }" });
    await activate(page.getByRole("button", { name: /Review Antihero/ }), info);
    await activate(
      page.getByRole("button", { name: "Show answer", exact: true }),
      info,
    );
    await checkLayout(page, info, "larger-text");
  },
);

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
    ).toHaveAccessibleName(/1 items ready/);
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
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toContainText("Next review");
    await checkLayout(page, info, "waiting-until-due");
    await page.clock.fastForward(615000);
    await expect(
      page.getByRole("button", { name: /Review Antihero/ }),
    ).toBeEnabled();
  },
);

test(
  "extra discoveries show opt-in, " + "pending and ranked source evidence",
  async ({ page }, info) => {
    await page.goto("/qa/?discover=1");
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

test("the review menu renders every option in one card style", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/qa/?surface=menu");
  const options = page.getByRole("list").getByRole("button");
  await expect(options).toHaveText([
    /Review by episode/,
    /Flashcards/,
    /Keep the language close/,
    /Situation practice/,
  ]);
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

test("the player draws its controls as icons, not glyphs", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=player");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  for (const name of [
    "Previous line",
    "Play",
    "Next line",
    "Player settings",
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
  await activate(page.getByRole("button", { name: "Player settings" }), info);
  for (const name of ["Study report", "Choose capture"]) {
    await expect(
      page.getByRole("button", { name }).locator("svg[aria-hidden]"),
      name,
    ).toHaveCount(1);
  }
  await page.screenshot({path:info.outputPath('player.png'),fullPage:true});
});

test('an open reading document exclusively owns the bottom playback chrome',async({page})=>{
  await page.goto('/qa/?surface=reader-player-ownership');
  await expect(page.getByTestId('reading-audio-owner')).toBeVisible();
  await expect(page.getByLabel('Open the player')).toHaveCount(0);
  // The retained episode audio stays mounted so its identity and checkpoint
  // survive; only its competing compact controls are hidden.
  await expect(page.locator('audio')).toHaveCount(1);
});

test('the player moves left and right through neighboring episodes',async({page},info)=>{
  await page.goto('/qa/?surface=player');
  await expect(page.getByRole('heading',{name:'S01E02 Episode 2'})).toBeVisible();
  await expect(page.getByText('Episode 2 of 3',{exact:true})).toBeVisible();

  await page.getByRole('button',{name:'Next episode: S01E03 Episode 3'}).click();
  await expect(page.getByRole('heading',{name:'S01E03 Episode 3'})).toBeVisible();
  await expect(page.getByText('Episode 3 of 3',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'No next episode'})).toBeDisabled();

  await page.getByRole('button',{name:'Previous episode: S01E02 Episode 2'}).click();
  await page.getByRole('button',{name:'Previous episode: S01E01 Episode 1'}).click();
  await expect(page.getByRole('heading',{name:'S01E01 Episode 1'})).toBeVisible();
  await expect(page.getByText('Episode 1 of 3',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'No previous episode'})).toBeDisabled();
  await checkLayout(page,info,'player-episode-navigation');
});

test('the definition play button stops at the end of only that subtitle',async({page},info)=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/v2/episodes/sample-ep2/audio*',route=>route.fulfill({
    path:new URL('../../mobile/public/qa-audio.m4a',import.meta.url).pathname,
    contentType:'audio/mp4',
  }));
  await page.goto('/qa/?surface=player');
  const audio=page.locator('audio');
  await expect(audio).toHaveCount(1);
  await activate(page.getByRole('button',{name:'著しく',exact:true}),info);
  const playSubtitle=page.getByRole('button',{name:'Play sentence',exact:true});
  await expect(playSubtitle).toBeVisible();
  // Dictionary data can replace the sheet contents while its offline result
  // is refreshed. Wait for that swap, then use the project's real mouse/touch
  // activation so media playback receives a trusted user gesture.
  await expect(page.getByText('Looking up…')).toHaveCount(0);
  await activate(playSubtitle,info);

  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeGreaterThan(0.1);
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).paused),{timeout:4000}).toBe(true);
  const stoppedAt=await audio.evaluate(node=>(node as HTMLAudioElement).currentTime);
  expect(stoppedAt).toBeGreaterThanOrEqual(1.15);
  expect(stoppedAt).toBeLessThanOrEqual(1.3);

  // The one-shot boundary must be cleared. Regular playback should continue
  // into the rest of the episode after the learner closes the definition.
  await page.getByRole('button',{name:/^Close (著しく|秩序)$/}).click();
  await page.getByRole('button',{name:'Play',exact:true}).click();
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeGreaterThan(1.4);
  await page.getByRole('button',{name:'Pause',exact:true}).click();
  expect(errors).toEqual([]);
});

test('opening the dictionary lets the current subtitle finish, then pauses',async({page},info)=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/v2/episodes/sample-ep2/audio*',route=>route.fulfill({
    path:new URL('../../mobile/public/qa-audio.m4a',import.meta.url).pathname,
    contentType:'audio/mp4',
  }));
  await page.goto('/qa/?surface=player');
  const audio=page.locator('audio');
  await expect(audio).toHaveCount(1);
  await activate(page.getByRole('button',{name:'Play',exact:true}),info);
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeGreaterThan(0.1);

  await activate(page.getByRole('button',{name:'著しく',exact:true}),info);
  await expect(page.getByRole('dialog',{name:'著しく',exact:true})).toBeVisible();
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).paused),{timeout:4000}).toBe(true);
  const stoppedAt=await audio.evaluate(node=>(node as HTMLAudioElement).currentTime);
  expect(stoppedAt).toBeGreaterThanOrEqual(1.15);
  expect(stoppedAt).toBeLessThanOrEqual(1.3);

  // Dismissing the sheet removes its temporary guard. The learner explicitly
  // chose to return to the episode, so ordinary Play can continue onward.
  await page.getByRole('button',{name:/^Close (著しく|秩序)$/}).click();
  await page.getByRole('button',{name:'Play',exact:true}).click();
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeGreaterThan(1.4);
  await page.getByRole('button',{name:'Pause',exact:true}).click();
  expect(errors).toEqual([]);
});

test('the player translates full subtitle thoughts inline and in word details',async({page},info)=>{
  await page.goto('/qa/?surface=player');
  const word=page.getByRole('button',{name:/^秩序/});
  await expect(word).toBeVisible();

  // Word details translate the whole displayed thought even while persistent
  // inline translations are still off.
  await activate(word,info);
  const definition=page.getByRole('dialog',{name:'秩序',exact:true});
  await expect(definition.locator('p.reading-quote').filter({hasText:'弁護士の信用と秩序を著しく低下させたんだぞ。'})).toBeVisible();
  await expect(definition.getByRole('region',{name:'Sentence translation'}).getByText('You significantly undermined the trust and order of the legal profession.',{exact:true})).toBeVisible();
  await definition.getByRole('button',{name:'Close 秩序',exact:true}).click();

  await activate(page.getByRole('button',{name:'Player settings'}),info);
  const toggle=page.getByRole('switch',{name:'Show translations'});
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole('button',{name:'Close player settings'}).click();
  await expect(page.getByText('You significantly undermined the trust and order of the legal profession.',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('player-translations.png'),fullPage:true});
  expect(await page.locator('main').evaluate(main=>main.scrollWidth<=main.clientWidth+1)).toBe(true);
  await page.reload();
  await activate(page.getByRole('button',{name:'Player settings'}),info);
  await expect(page.getByRole('switch',{name:'Show translations'})).toBeChecked();
});

test('the first resumable seconds are checkpointed before the five-second throttle',async({page})=>{
  await page.route('**/v2/episodes/sample-ep2/audio*',route=>route.fulfill({
    path:new URL('../../mobile/public/qa-audio.m4a',import.meta.url).pathname,
    contentType:'audio/mp4',
  }));
  await page.goto('/qa/?surface=player');
  expect(await page.evaluate(()=>localStorage.getItem('savi.pos:qa-account:sample-ep2'))).toBeNull();

  await page.getByRole('button',{name:'Play',exact:true}).click();
  const audio=page.locator('audio');
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime),{timeout:6000}).toBeGreaterThan(3.1);
  const checkpoint=await expect.poll(
    ()=>page.evaluate(()=>localStorage.getItem('savi.pos:qa-account:sample-ep2')),
    {timeout:1500},
  ).not.toBeNull();
  void checkpoint;
  const saved=Number(await page.evaluate(()=>localStorage.getItem('savi.pos:qa-account:sample-ep2')));
  expect(saved).toBeGreaterThanOrEqual(3000);
  await page.getByRole('button',{name:'Pause',exact:true}).click();
});

test('current audio survives a fresh app load and stays on the home surface',async({page})=>{
  await page.route('**/v2/episodes/sample-current/audio*',route=>route.fulfill({
    path:new URL('../../mobile/public/qa-audio.m4a',import.meta.url).pathname,
    contentType:'audio/mp4',
  }));

  await page.goto('/qa/?surface=current-audio&seed=1');
  await expect(page.getByLabel('Open the player')).toContainText('The episode that stays');
  expect(await page.evaluate(()=>localStorage.getItem('savi.pos:qa-account:sample-current'))).toBe('12500');

  // A second navigation creates a fresh JS process while preserving the
  // browser/app local storage, matching tomorrow's app relaunch.
  await page.goto('/qa/?surface=current-audio');
  expect(await page.evaluate(()=>localStorage.getItem('savi.pos:qa-account:sample-current'))).toBe('12500');
  const current=page.getByLabel('Open the player');
  await expect(current).toContainText('The episode that stays');
  await expect(current).toContainText('0:13 / 0:30');
  await expect(page.getByRole('button',{name:'Play',exact:true})).toBeVisible();

  // Playwright's path-backed media response is not byte-range seekable, so it
  // cannot actually play from the synthetic 12.5 s checkpoint. The restore
  // contract is proven above; start the same durable owner from zero for the
  // independent live tracking proof below. A dedicated QA seed clears the
  // checkpoint after the old page's real pagehide persistence has run.
  await page.goto('/qa/?surface=current-audio&seed=tracking');
  await expect(current).toContainText('The episode that stays');
  await expect(current).toContainText('0:00 / 0:30');

  const dock=page.getByTestId('now-playing-dock');
  await expect(dock).toBeVisible();
  const layout=await page.locator('main').evaluate((main,dockElement)=>{
    const mainBox=main.getBoundingClientRect();
    const dockBox=(dockElement as HTMLElement).getBoundingClientRect();
    return {
      dockPosition:getComputedStyle(dockElement as HTMLElement).position,
      mainBottom:mainBox.bottom,
      dockTop:dockBox.top,
    };
  },await dock.elementHandle());
  expect(layout.dockPosition).not.toBe('fixed');
  expect(layout.mainBottom).toBeLessThanOrEqual(layout.dockTop+1);

  const audio=page.locator('audio');
  await audio.evaluate(node=>node.setAttribute('data-qa-instance','persistent'));
  await page.getByRole('button',{name:'Stats',exact:true}).click();
  await expect(dock).toBeVisible();
  await expect(audio).toHaveCount(1);
  await expect(audio).toHaveAttribute('data-qa-instance','persistent');

  // Navigation minimizes this same PlayerView instead of unmounting it. Its
  // playback tracker and engagement clock must therefore keep owning the
  // audio, not merely leave an untracked native/browser element making noise.
  await page.getByRole('button',{name:'Play',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>(window as Window & {
    __saviQaActivity?:{heard:unknown[]};
  }).__saviQaActivity?.heard.length??0),{timeout:5000}).toBeGreaterThan(0);
  await page.waitForTimeout(5200);
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(50);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>page.evaluate(()=>(window as Window & {
    __saviQaActivity?:{sessions:Array<{kind?:string;source?:string;engagedMs?:number}>};
  }).__saviQaActivity?.sessions.length??0),{timeout:3000}).toBeGreaterThan(0);
  const activity=await page.evaluate(()=>(window as Window & {
    __saviQaActivity?:{sessions:Array<{kind?:string;source?:string;engagedMs?:number}>};
  }).__saviQaActivity?.sessions??[]);
  expect(activity).toContainEqual(expect.objectContaining({
    kind:'relisten',
    source:'relisten:sample-current',
    engagedMs:expect.any(Number),
  }));
  const relisten=activity.find(session=>session.source==='relisten:sample-current');
  expect(relisten?.engagedMs).toBeGreaterThanOrEqual(5000);

  // With no second library item, completion loops the same recording rather
  // than leaving the player stopped at its end.
  await audio.evaluate(node=>(node as HTMLAudioElement).dispatchEvent(new Event('ended')));
  await expect(page.getByRole('button',{name:'Pause',exact:true})).toBeVisible();
  await expect.poll(()=>audio.evaluate(node=>(node as HTMLAudioElement).currentTime)).toBeLessThan(2);

  await page.getByRole('button',{name:'Close the player'}).click();
  await page.goto('/qa/?surface=current-audio');
  await expect(page.getByLabel('Open the player')).toHaveCount(0);
});

test('a show finale keeps playing into the next show and wraps the library',async({page})=>{
  for(const id of ['continuous-one-1','continuous-one-2','continuous-two-1']){
    await page.route(`**/v2/episodes/${id}/audio*`,route=>route.fulfill({
      path:new URL('../../mobile/public/qa-audio.m4a',import.meta.url).pathname,
      contentType:'audio/mp4',
    }));
  }
  await page.goto('/qa/?surface=continuous-audio&seed=1');
  const dock=page.getByLabel('Open the player');
  await expect(dock).toContainText('S01E02 Finale');
  await page.getByRole('button',{name:'Play',exact:true}).click();
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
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
  await page.goto("/qa/?surface=composer");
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

  await expect(box).toHaveValue("Quiero comprar un martillo");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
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
    await page.route("**/v2/episodes/sample-ep2/audio*", (route) =>
      route.fulfill({
        path: new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
          .pathname,
        contentType: "audio/mp4",
      }),
    );
    await page.goto("/qa/?surface=player");
    const audio = page.locator("audio");
    await expect(audio).toHaveCount(1);
    await activate(
      page.getByRole("button", { name: "著しく", exact: true }),
      info,
    );
    const playSubtitle = page.getByRole("button", {
      name: "Play this subtitle",
      exact: true,
    });
    await expect(playSubtitle).toBeVisible();
    // Dictionary data can replace the sheet contents while its offline result
    // is refreshed. Wait for that swap, then use the project's real mouse/touch
    // activation so media playback receives a trusted user gesture.
    await expect(page.getByText("Looking up…")).toHaveCount(0);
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
    await page.getByRole("button", { name: "Close", exact: true }).click();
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
    await page.route("**/v2/episodes/sample-ep2/audio*", (route) =>
      route.fulfill({
        path: new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
          .pathname,
        contentType: "audio/mp4",
      }),
    );
    await page.goto("/qa/?surface=player");
    const audio = page.locator("audio");
    await expect(audio).toHaveCount(1);
    await activate(
      page.getByRole("button", { name: "Play", exact: true }),
      info,
    );
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(0.1);

    await activate(
      page.getByRole("button", { name: "著しく", exact: true }),
      info,
    );
    await expect(
      page.getByRole("dialog", { name: "Definition of 著しい" }),
    ).toBeVisible();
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

    // Dismissing the sheet removes its temporary guard. The learner explicitly
    // chose to return to the episode, so ordinary Play can continue onward.
    await page.getByRole("button", { name: "Close", exact: true }).click();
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
    const definition = page.getByRole("dialog", { name: "Definition of 秩序" });
    await expect(
      definition.getByText("弁護士の信用と秩序を著しく低下させたんだぞ。", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      definition.getByText(
        "You significantly undermined the trust and order of the legal " +
          "profession.",
        { exact: true },
      ),
    ).toBeVisible();
    await definition.getByRole("button", { name: "Close" }).click();

    await activate(page.getByRole("button", { name: "Player settings" }), info);
    const toggle = page.getByRole("switch", { name: "Show translations" });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.getByRole("button", { name: "Close player settings" }).click();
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
    await activate(page.getByRole("button", { name: "Player settings" }), info);
    await expect(
      page.getByRole("switch", { name: "Show translations" }),
    ).toBeChecked();
  },
);

test(
  "the first resumable seconds are checkpointed before the five-second " +
    "throttle",
  async ({ page }) => {
    await page.route("**/v2/episodes/sample-ep2/audio*", (route) =>
      route.fulfill({
        path: new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
          .pathname,
        contentType: "audio/mp4",
      }),
    );
    await page.goto("/qa/?surface=player");
    expect(
      await page.evaluate(() =>
        localStorage.getItem("savi.pos:qa-account:sample-ep2"),
      ),
    ).toBeNull();

    await page.getByRole("button", { name: "Play", exact: true }).click();
    const audio = page.locator("audio");
    await expect
      .poll(
        () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
        { timeout: 6000 },
      )
      .toBeGreaterThan(3.1);
    const checkpoint = await expect
      .poll(
        () =>
          page.evaluate(() =>
            localStorage.getItem("savi.pos:qa-account:sample-ep2"),
          ),
        { timeout: 1500 },
      )
      .not.toBeNull();
    void checkpoint;
    const saved = Number(
      await page.evaluate(() =>
        localStorage.getItem("savi.pos:qa-account:sample-ep2"),
      ),
    );
    expect(saved).toBeGreaterThanOrEqual(3000);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  },
);

test(
  "current audio survives a fresh app " + "load and stays on the home surface",
  async ({ page }) => {
    await page.route("**/v2/episodes/sample-current/audio*", (route) =>
      route.fulfill({
        path: new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
          .pathname,
        contentType: "audio/mp4",
      }),
    );

    await page.goto("/qa/?surface=current-audio&seed=1");
    await expect(page.getByLabel("Open the player")).toContainText(
      "The episode that stays",
    );
    expect(
      await page.evaluate(() =>
        localStorage.getItem("savi.pos:qa-account:sample-current"),
      ),
    ).toBe("12500");

    // A second navigation creates a fresh JS process while preserving the
    // browser/app local storage, matching tomorrow's app relaunch.
    await page.goto("/qa/?surface=current-audio");
    expect(
      await page.evaluate(() =>
        localStorage.getItem("savi.pos:qa-account:sample-current"),
      ),
    ).toBe("12500");
    const current = page.getByLabel("Open the player");
    await expect(current).toContainText("The episode that stays");
    await expect(current).toContainText("0:13 / 0:30");
    await expect(
      page.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();

    // Playwright's path-backed media response is not byte-range seekable, so it
    // cannot actually play from the synthetic 12.5 s checkpoint. The restore
    // contract is proven above; start the same durable owner from zero for the
    // independent live tracking proof below. A dedicated QA seed clears the
    // checkpoint after the old page's real pagehide persistence has run.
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
                  __saviQaActivity?: { heard: unknown[] };
                }
              ).__saviQaActivity?.heard.length ?? 0,
          ),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    await page.waitForTimeout(5200);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.waitForTimeout(50);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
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
    for (const id of [
      "continuous-one-1",
      "continuous-one-2",
      "continuous-two-1",
    ]) {
      await page.route(`**/v2/episodes/${id}/audio*`, (route) =>
        route.fulfill({
          path: new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
            .pathname,
          contentType: "audio/mp4",
        }),
      );
    }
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
