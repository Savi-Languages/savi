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
