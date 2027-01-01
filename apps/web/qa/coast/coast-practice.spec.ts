import { expect, test, type Page } from "@playwright/test";

async function openPractice(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  const direct = nav.getByRole("button", { name: "Practice", exact: true });
  const more = nav.getByRole("button", { name: /More/ });
  await direct.or(more).first().waitFor();
  if (await direct.isVisible()) {
    await direct.click();
  } else {
    await more.click();
    await page
      .getByRole("button", { name: /Practice/ })
      .first()
      .click();
  }
}

test("a private spoken reply supports replay or a typed fallback", async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Route silence to the browser encoder. Never open a physical input.
  await page.addInitScript(() => {
    const streams: MediaStream[] = [];
    const clocks: AudioContext[] = [];
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        syntheticReply: true,
        async getUserMedia() {
          const clock = new AudioContext();
          clocks.push(clock);
          const source = clock.createConstantSource();
          source.offset.value = 0;
          const output = clock.createMediaStreamDestination();
          source.connect(output);
          source.start();
          await clock.resume();
          streams.push(output.stream);
          return output.stream;
        },
        status() {
          return streams.map((stream, i) => ({
            state: stream.getAudioTracks()[0].readyState,
            seconds: clocks[i].currentTime,
          }));
        },
      },
    });
    window.addEventListener("pagehide", () => {
      for (const clock of clocks) void clock.close();
    });
  });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (["POST", "PUT", "PATCH"].includes(request.method()))
      sent.push(new URL(request.url()).pathname);
  });
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&practice&slowAudio",
  );
  expect(
    await page.evaluate(() => "syntheticReply" in navigator.mediaDevices),
  ).toBe(true);
  const state = () =>
    page.evaluate(() => {
      const mic = navigator.mediaDevices as MediaDevices & {
        status(): { state: string; seconds: number }[];
      };
      return mic.status();
    });
  await openPractice(page);
  await page
    .getByRole("button", { name: /Try a reply/ })
    .first()
    .click();
  const section = page.getByRole("region", {
    name: "Private speaking practice",
  });
  const act = (name: string) =>
    section.getByRole("button", { name, exact: true }).press("Enter");
  const audio = section.getByLabel("Replay your reply");
  async function inspect() {
    for (const theme of ["dark", "light"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.coast = value;
      }, theme);
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("reply-" + theme + ".png"),
        animations: "disabled",
      });
      expect(
        await section.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    const skip = section.getByRole("button", { name: "Skip speaking" });
    const overflow = await skip.evaluate((button) => {
      const label = button.textContent;
      try {
        button.textContent = "Skip speaking and keep my written response";
        const panel = button.closest("section")!;
        return Math.max(
          panel.scrollWidth - panel.clientWidth,
          button.scrollWidth - button.clientWidth,
          button.scrollHeight - button.clientHeight,
        );
      } finally {
        button.textContent = label;
      }
    });
    expect(overflow).toBeLessThanOrEqual(1);
  }
  await expect(section).toBeVisible();
  await page.getByLabel("Your response").fill("A draft to keep");
  const source = page.locator(".coast-practice > audio");
  const voice = page.getByRole("button", { name: "Play sentence" });
  await expect(voice).toBeEnabled();
  await source.evaluate((el: HTMLAudioElement) => {
    el.muted = true;
    el.playbackRate = 0.5;
  });
  await act("Play original");
  await expect(voice).toBeDisabled();
  await expect
    .poll(() => source.evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeGreaterThan(0);
  expect(await state()).toEqual([]);
  await act("Record reply");
  await expect(source).toHaveJSProperty("paused", true);
  // Windows WebKit lacks a recorder. Exercise the typed fallback there.
  if (await page.evaluate(() => typeof MediaRecorder === "undefined")) {
    expect(info.project.use.browserName).toBe("webkit");
    await expect(section.getByRole("alert")).toHaveText(
      "Microphone unavailable. You can type or skip.",
    );
    await expect(audio).toHaveCount(0);
    await expect(voice).toBeEnabled();
    expect(await state()).toEqual([]);
    await inspect();
    await act("Skip speaking");
    await expect(section.getByText("Practice aloud")).toBeVisible();
    await expect(page.getByLabel("Your response")).toHaveValue(
      "A draft to keep",
    );
    expect(sent).toEqual([]);
    return;
  }
  await expect(section.getByText("Recording…")).toBeVisible();
  await expect(voice).toBeDisabled();
  await expect(
    section.getByRole("button", {
      name: "Play original",
    }),
  ).toBeDisabled();
  await expect
    .poll(async () => (await state())[0].seconds)
    .toBeGreaterThan(0.5);
  expect((await state())[0].state).toBe("live");
  await act("Stop recording");
  await expect(audio).toHaveAttribute("src", /^blob:/);
  await expect(voice).toBeEnabled();
  expect((await state())[0].state).toBe("ended");
  await audio.evaluate(async (el: HTMLAudioElement) => {
    el.muted = true;
    el.loop = true;
    await el.play();
  });
  await expect(voice).toBeDisabled();
  await act("Play original");
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(source).toHaveJSProperty("paused", false);
  await audio.evaluate(async (el: HTMLAudioElement) => {
    el.loop = false;
    await el.play();
  });
  await expect(source).toHaveJSProperty("paused", true);
  await expect(audio).toHaveAttribute("src", /^blob:/);
  await inspect();
  await act("Try again");
  await expect(section.getByText("Recording…")).toBeVisible();
  await expect(audio).toHaveCount(0);
  await act("Discard");
  await expect(voice).toBeEnabled();
  expect((await state()).map((track) => track.state)).toEqual([
    "ended",
    "ended",
  ]);
  await expect(section.getByText("Record reply")).toBeVisible();
  await act("Record reply");
  await expect(section.getByText("Recording…")).toBeVisible();
  await act("Skip speaking");
  expect((await state())[2].state).toBe("ended");
  await expect(page.getByLabel("Your response")).toHaveValue("A draft to keep");
  expect(sent).toEqual([]);
});

test("offline replies separate a hint from next-day recall", async ({
  page,
}, info) => {
  const at = Date.UTC(2026, 6, 20, 9);
  await page.clock.setFixedTime(at);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    });
  });
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&practice&slowAudio&plan",
  );
  await openPractice(page);
  const app = page.locator(".coast-practice");
  const act = async (name: string) =>
    app.getByRole("button", { name, exact: true }).press("Enter");
  const enter = () =>
    app.getByRole("button", { name: /Two-turn practice/ }).press("Enter");
  await enter();
  await app.getByLabel("Recent words").selectOption("同じ言葉");
  const sent: string[] = [];
  page.on("request", (request) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method()))
      sent.push(new URL(request.url()).pathname);
  });
  await page.context().setOffline(true);
  await act("Start conversation");
  await expect(app).toContainText("同じ言葉");
  await act("Record reply");
  await expect(app).toContainText("Microphone unavailable");
  await act("More challenge");
  await act("I replied aloud");
  await expect(app).toContainText("Give two options");
  await act("I replied aloud");
  await act("Save prompted use");
  await expect(app).toContainText("Prompted 1 · Unaided 0");
  await act("Back to Practice");
  await page.clock.setFixedTime(at + 86_400_000);
  await enter();
  await act("Try a new scene");
  await expect(app).toContainText("A visitor");
  await expect(app).not.toContainText("同じ言葉");
  await act("I replied aloud");
  await expect(app).not.toContainText("同じ言葉");
  await act("I replied aloud");
  await act("Save unaided use");
  await expect(app).toContainText("Prompted 1 · Unaided 1");
  await act("Back to Practice");
  await enter();
  await app.getByLabel("Word to practice").fill("もう一度".repeat(18));
  await act("Start conversation");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((v) => {
      document.documentElement.dataset.coast = v;
    }, theme);
    await app.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
    expect(
      await app.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: info.outputPath("conversation-" + theme + ".png"),
      animations: "disabled",
    });
  }
  await act("Skip this scene");
  await expect(app).toContainText("No use recorded.");
  expect(sent).toEqual([]);
});

test("Practice playback, search, feedback and consent", async ({ page: p }) => {
  // The daemon adds the capture ID to its media URL, so use the local
  // HTTP clip. A blob URL with an appended query cannot be played.
  await p.goto("/qa/reading.html?shows&library&coastHome&practice&slowAudio");
  const action = async (name: string) => {
    await p
      .getByRole("button", { name, exact: true })
      .first()
      .click({ timeout: 14000 });
  };
  await openPractice(p);
  await p.locator(".practice-hero").waitFor({ timeout: 9000 });

  await action("Immersion preferences");
  const prefs = p.getByRole("dialog", { name: "Immersion preferences" });
  await expect(prefs).toBeVisible();
  const fraction = await prefs.evaluate(
    (dialog) => dialog.getBoundingClientRect().height / window.innerHeight,
  );
  expect(fraction).toBeLessThanOrEqual(0.81);
  const slack = await prefs.evaluate((dialog) => {
    const content = dialog.querySelector(".subtitle-prefs")!;
    return (
      dialog.getBoundingClientRect().bottom -
      content.getBoundingClientRect().bottom
    );
  });
  if ((p.viewportSize()?.width ?? 0) < 768) {
    expect(Math.round(fraction * 100)).toBe(70);
    await expect(
      prefs.getByRole("button", {
        name: "Close Immersion preferences",
      }),
    ).toBeInViewport();
  } else {
    expect(slack).toBeLessThan(58);
  }
  const prefAutoplay = prefs.getByRole("switch", {
    name: /^Play the next episode/,
  });
  await expect(prefAutoplay).not.toBeChecked();
  await prefAutoplay.click();
  await expect(prefAutoplay).toBeChecked();
  await prefAutoplay.click();
  await expect(prefAutoplay).not.toBeChecked();
  await action("Close Immersion preferences");
  await p.locator(".practice-hero").click();
  await p.locator(".practice-transport").waitFor({ timeout: 8000 });

  await action("Hear the scene");
  await p
    .getByRole("button", { name: "Pause", exact: true })
    .waitFor({ timeout: 7000 });
  await action("Pause");
  await action("Next moment");
  await action("Reveal dialogue");
  await action("Save this moment");
  await expect(
    p.getByRole("button", { name: "Moment saved", exact: true }),
  ).toBeDisabled();
  const saved = p.getByLabel("Saved lines", { exact: true });
  await expect(saved).toHaveValue("1");
  await expect(saved).toContainText("紅茶");
  await action("Hide dialogue");
  await expect(saved).not.toContainText("紅茶");
  await action("Previous moment");
  await expect(saved).toHaveValue("");
  await saved.selectOption("1");
  await action("Practice this line");
  const original = p.locator(".coast-practice > audio");
  await original.evaluate((audio: HTMLAudioElement) => {
    audio.muted = true;
  });
  await action("Play original");
  // The saved line starts 18 seconds into the show and 4 into this edit.
  await expect
    .poll(
      () => original.evaluate((audio: HTMLAudioElement) => audio.currentTime),
      { timeout: 9000 },
    )
    .toBeGreaterThanOrEqual(4);
  await expect(original).toHaveJSProperty("paused", true, { timeout: 9000 });
  const end = await original.evaluate(
    (audio: HTMLAudioElement) => audio.currentTime,
  );
  expect(Math.abs(end - 7)).toBeLessThan(0.15);
  await expect(p.getByLabel("Replay your reply")).toHaveCount(0);
  await action("Back to Practice");
  const jump = async (name: RegExp) =>
    p.getByRole("button", { name }).first().click({ timeout: 6000 });
  await jump(/Stay with this show/);
  const autoplay = p.getByRole("switch", { name: "Autoplay next episode" });
  await expect(autoplay).toHaveCSS("width", "45px");
  await autoplay.press("Space");
  await expect(autoplay).toBeChecked();
  await autoplay.press("Space");
  await expect(autoplay).not.toBeChecked();
  await action("Back to Practice");
  await jump(/How did they say it/);
  await action("Order tea");
  await action("Find examples");
  await p
    .getByText(/Use お願いします/)
    .first()
    .waitFor({ timeout: 8000 });
  await action("Back to Practice");
  await jump(/Try a reply/);
  await action("Skip speaking");
  await action("Practice aloud");
  await action("Give me a situation");
  await p.getByText("Order a cup of tea.").waitFor({ timeout: 8000 });
  const reply = p.getByLabel("Your response");
  await reply.fill("An unsent reply");
  await action("Give me a situation");
  const dialog = p.getByRole("dialog", { name: "Replace your draft?" });
  await expect(dialog).toBeVisible();
  await action("Keep writing");
  await expect(dialog).toHaveCount(0);
  await expect(reply).toHaveValue("An unsent reply");
  await action("Give me a situation");
  await action("Replace draft");
  await expect(reply).toHaveValue("");
  await reply.fill("紅茶をお願いします。");
  await action("Get feedback");
  await p.getByText(/For a polite request/).waitFor({ timeout: 8000 });
  await action("Back to Practice");
  await action("Try a scene");

  await expect(p.getByText("Before your first scene")).toBeVisible();
});

test("Scene setup retries, changes situation and opens history", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&practice&rejectScenePool",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await openPractice(page);
  await button("Try a scene").click();
  await button("Got it").click();
  await button("Retry loading words").click();
  await expect(button("Begin")).toBeEnabled();
  await button("By the sea").click();
  await expect(page.getByText("Ask a local for directions")).toBeVisible();
  await button("Back").click();
  await button("Earlier conversations").click();
  await expect(
    page.getByRole("heading", { name: "Earlier conversations" }),
  ).toBeVisible();
  await expect(button("Begin")).toHaveCount(0);
  await page.getByRole("button", { name: /みかんを二つ/ }).click();
  await expect(page.getByText("はい、お願いします。")).toBeVisible();
  await button("Speak your turn").click();
  const hold = button("Hold to speak");
  await expect(hold).toBeVisible();
  await button("Type instead").click();
  await page.getByPlaceholder("Say something…").fill("二つください。");
  await expect(button("Send")).toBeEnabled();
  await button("End scene").click();
  await button("See how it went").click();
  await expect(page.getByText("Looking back", { exact: true })).toBeVisible();
  await expect(page.getByText(/You responded politely/)).toBeVisible();
  await button("New scene").click();
  await expect(button("Begin")).toBeEnabled();
});
