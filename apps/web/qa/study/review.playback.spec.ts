import {
  blockExternalRequests,
  activate,
  checkLayout,
  savedPosition,
} from "./review.testFixtures";
import { test, expect, type Page } from "@playwright/test";
import { servePlayerAudio } from "../playerAudio";

test.beforeEach(blockExternalRequests);

function transcript(page: Page) {
  return page.getByRole("region", { name: "Passages" }).filter({
    has: page.getByRole("article", { name: "Episode transcript" }),
  });
}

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
  const queue = page.getByRole("navigation", { name: "Episodes" });
  const step = (name: string) => queue.getByRole("button", { name });
  for (const name of ["Back", "Read", "Listen", "Player settings"]) {
    await expect(
      header.getByRole("button", { name, exact: true }),
    ).toBeInViewport({ ratio: 1 });
  }
  for (const name of [
    "Previous episode: S01E01 Episode 1",
    "Next episode: S01E03 Episode 3",
  ]) {
    const control = step(name);
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  for (const row of [header, queue]) {
    expect(
      await row.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }

  await step("Next episode: S01E03 Episode 3").click();
  await expect(
    page.getByRole("heading", { name: "S01E03 Episode 3" }),
  ).toBeVisible();
  await expect(page.getByText("Episode 3 of 3", { exact: true })).toBeVisible();
  await expect(step("No next episode")).toBeDisabled();

  await step("Previous episode: S01E02 Episode 2").click();
  await step("Previous episode: S01E01 Episode 1").click();
  await expect(
    page.getByRole("heading", { name: "S01E01 Episode 1" }),
  ).toBeVisible();
  await expect(page.getByText("Episode 1 of 3", { exact: true })).toBeVisible();
  await expect(step("No previous episode")).toBeDisabled();
  await checkLayout(page, info, "player-episode-navigation", transcript(page));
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
    // The sentence ends at 1.2 s. Preserve the 200 ms speech tail.
    expect(stoppedAt).toBeCloseTo(1.4, 1);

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
    // Give a real gesture time to finish without changing playbackRate.
    // The Linux WebKit decoder can stall when a WAV starts at half speed.
    const end = 3.2;
    await page.goto("/qa/?surface=player&boundaryCue");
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
      .toBeGreaterThan(0.6);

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
      audio.evaluate((node, target) => {
        const el = node as HTMLAudioElement;
        const ranges = el.seekable;
        const seekable = Array.from(
          { length: ranges.length },
          (_, i) => ranges.start(i) <= target && ranges.end(i) >= target,
        ).some(Boolean);
        return { stoppedAt: el.currentTime, seekable, seeking: el.seeking };
      }, end);
    await expect
      .poll(async () => {
        const state = await position();
        return (
          !state.seeking &&
          (!state.seekable || Math.abs(state.stoppedAt - end) <= 0.01)
        );
      })
      .toBe(true);
    const { stoppedAt, seekable } = await position();
    if (seekable) {
      expect(Math.abs(stoppedAt - end)).toBeLessThanOrEqual(0.01);
    } else {
      expect(stoppedAt).toBeGreaterThanOrEqual(end - 0.05);
      expect(stoppedAt).toBeLessThanOrEqual(end + 0.1);
    }

    // Dismissing the sheet removes its temporary guard. The learner explicitly
    // chose to return to the episode, so ordinary Play can continue onward.
    await dialog.getByRole("button", { name: "Close 著しく" }).click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(end + 0.2);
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
    const passages = transcript(page);
    await expect(
      passages.getByText(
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
      await passages.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await page.reload();
    const restored = await openTranscriptDisplay();
    await expect(
      restored.getByRole("switch", { name: "Show translations" }),
    ).toBeChecked();
  },
);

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
