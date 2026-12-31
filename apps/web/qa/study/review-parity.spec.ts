import { expect, test } from "@playwright/test";

test("mixed preferences carry into an episode and back", async ({
  page,
}, info) => {
  test.setTimeout(150000);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const checkbox = (name: string) =>
    page.getByRole("checkbox", { name, exact: true });
  const options = page.getByText("Review preferences", { exact: true });
  const mixed = "/qa/?surface=menu&largeShelf&flashcardLibrary&singleCard";
  const slider = page.getByRole("slider", { name: "Session size" });
  const summary = page.locator(".due-finish");
  const grades = page.locator(".coast-grades button");
  await page.addInitScript(
    (dark) => localStorage.setItem("soak.appearance", dark ? "dark" : "light"),
    info.project.name === "desktop",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto(mixed, { waitUntil: "commit" });
  await button("Review options").click({ timeout: 45000 });
  await page.getByRole("radio", { name: "Production" }).click();
  await slider.press("Home");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("6");
  await page.keyboard.press("Escape");
  await button("Start review").click();
  await expect(page.getByText("単語1", { exact: true })).toHaveCount(0);
  await page.keyboard.press("p");
  await expect(page.getByText("単語1", { exact: true })).toHaveCount(0);
  await button("Show answer").click();
  await button("Card details").click();
  await button("Card display settings").click();
  const pitch = checkbox("Pitch accent");
  const before = await pitch.isChecked();
  await pitch.setChecked(!before);
  await checkbox("Word audio").uncheck();
  await button("Done").click();
  await button("Close Card details").click();
  await expect(grades).toHaveCount(2);
  await page.keyboard.press("2");
  await expect(grades).toHaveCount(2);
  await page.keyboard.press("3");
  await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  await summary.getByRole("button", { name: "Done" }).click();
  await expect(button("Start review")).toBeVisible();

  await page.goto("/qa/?singleCard");
  await options.click();
  await expect(button("Production")).toHaveAttribute("aria-pressed", "true");
  await expect(button("6")).toHaveAttribute("aria-pressed", "true");
  await button("Card display").click();
  await expect(pitch).toBeChecked({ checked: !before });
  await expect(checkbox("Play button before the answer")).not.toBeChecked();
  await button("Done").click();
  await options.click();
  await button("Antihero").click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await expect(page.getByText("How do you say this?")).toBeVisible();
  await expect(page.getByRole("heading", { name: "著しい" })).toHaveCount(0);
  await page.keyboard.press("p");
  await expect(page.locator(".due-audio")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(grades).toHaveCount(2);
  await page.keyboard.press("4");
  await expect(grades).toHaveCount(2);
  await page.keyboard.press("1");
  await expect(summary.locator("dd")).toHaveText(["1", "0"]);
  await expect(
    summary.getByRole("button", { name: "Undo last rating" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(grades).toHaveCount(2);
  await page.keyboard.press("3");
  await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  await expect(page.locator("body")).not.toHaveAttribute("data-grade-count");
  await expect(
    summary.getByRole("button", { name: "Undo last rating" }),
  ).toBeInViewport();
  await expect(
    summary.getByRole("button", { name: "Back to episodes" }),
  ).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.screenshot({ path: info.outputPath("episode-summary.png") });
  await summary.getByRole("button", { name: "Back to episodes" }).click();
  await expect(button("Back to shows")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-grade-count", "1");
  await expect(page.locator("body")).toHaveAttribute(
    "data-episode-grade",
    "good",
  );
  await options.click();
  await button("Comprehension").click();
  await button("15").click();
  await page.goto(mixed);
  await button("Review options").click();
  await expect(slider).toHaveValue("15");
  await expect(
    page.getByRole("radio", { name: "Comprehension" }),
  ).toBeChecked();
});

test("Easy commits only the corrected grade in both scopes", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("soak.review.grades", "full"),
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const body = page.locator("body");
  const summary = page.locator(".due-finish");
  const correct = async () => {
    await button("Show answer").click();
    await page.keyboard.press("2");
    await expect(summary.locator("dd")).toHaveText(["0", "1"]);
    await summary.getByRole("button", { name: "Undo last rating" }).click();
    await expect(summary).toHaveCount(0);
    await page.keyboard.press("4");
    await expect(summary.locator("dd")).toHaveText(["0", "1"]);
  };
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary&singleCard");
  await button("Start review").click();
  await correct();
  await expect(body).not.toHaveAttribute("data-mixed-grades");
  await summary.getByRole("button", { name: "Done" }).click();
  await expect(body).toHaveAttribute("data-mixed-grades", "[4]");

  await page.goto("/qa/?singleCard");
  await button("Antihero").click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await correct();
  await expect(body).not.toHaveAttribute("data-grade-count");
  await button("Back to episodes").click();
  await expect(body).toHaveAttribute("data-grade-count", "1");
  await expect(body).toHaveAttribute("data-episode-grade", "easy");
});

interface QueueProbe {
  gradeQueue: {
    pending(): Promise<string[]>;
    drain(): Promise<{ posted: number }>;
  };
}

test("question retry and Back leave the previous grade undoable", async ({
  page,
}) => {
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/qa/?replayGrade");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const word = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  const remembered = page.getByRole("button", { name: /I remembered it/ });
  const undo = button("Undo last rating");
  const back = async () => {
    const handled = await page.evaluate(
      () =>
        !document.dispatchEvent(
          new Event("savi:native-back", { bubbles: true, cancelable: true }),
        ),
    );
    expect(handled).toBe(true);
  };
  const noWrites = async () => {
    const result = await page.evaluate(async () => ({
      pending: await (window as Window & QueueProbe).gradeQueue.pending(),
      receipt: sessionStorage.getItem("qa.episode-receipt"),
    }));
    expect(result).toEqual({ pending: [], receipt: null });
  };
  await button("Antihero").click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await expect(word("著しい")).toBeVisible();
  await button("Show answer").click();
  await remembered.click();
  await expect(word("秩序")).toBeVisible();
  await button("Show answer").click();
  await expect(undo).toBeEnabled();
  await noWrites();
  await button("Card details").click();
  await button("Ask a follow-up").click();
  const thread = page.getByRole("log", { name: "Passage discussion" });
  await button("How is it used here?").click();
  await button("Retry question").click();
  await expect(thread).toContainText("It refers to order.");
  const draft = page.getByRole("textbox");
  await draft.fill("Which other word is paired with it?");
  await button("Ask").click();
  await expect(thread).toContainText("The other word is trust.");
  await draft.fill("One more example");
  await back();
  await expect(thread).toHaveCount(0);
  await expect(button("Ask a follow-up")).toBeVisible();
  await back();
  await expect(word("秩序")).toBeVisible();
  await expect(remembered).toBeEnabled();
  await expect(button("Show answer")).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await noWrites();
  await button("Card details").click();
  await button("Ask a follow-up").click();
  await expect(draft).toHaveValue("One more example");
  await expect(thread).toContainText("The other word is trust.");
  await back();
  await expect(thread).toHaveCount(0);
  await back();
  await undo.click();
  await expect(word("著しい")).toBeVisible();
  await expect(remembered).toBeEnabled();
  await expect(undo).toHaveCount(0);
  await noWrites();
});

test("one pending grade survives reload and syncs with its contact", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/qa/?singleCard&replayGrade");
  const body = page.locator("body");
  const pending = () =>
    page.evaluate(() => (window as Window & QueueProbe).gradeQueue.pending());
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Antihero").click({ timeout: 45000 });
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  await button("Show answer").click();
  await page.keyboard.press("3");
  await button("Undo last rating").click();
  expect(await pending()).toEqual([]);
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.episode-receipt")),
  ).toBeNull();
  await page.keyboard.press("1");
  await button("Back to episodes").click();
  await expect(button("Back to shows")).toBeVisible();
  await expect.poll(pending).toEqual(["sample-1"]);
  const receipt = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("qa.episode-receipt") ?? "[]"),
  );
  expect(receipt).toEqual(["sample-1", "again", expect.any(String)]);
  await page.reload();
  await expect(button("Antihero")).toBeVisible({ timeout: 30000 });
  expect(await pending()).toEqual(["sample-1"]);
  await page.evaluate(() => sessionStorage.setItem("qa.reconnected", "yes"));
  const drain = () =>
    page.evaluate(() => (window as Window & QueueProbe).gradeQueue.drain());
  await drain();
  await expect.poll(pending).toEqual([]);
  await expect(body).toHaveAttribute("data-replayed-id", receipt[2]);
  await expect(body).toHaveAttribute("data-contact-id", receipt[2]);
  expect((await drain()).posted).toBe(0);
  await expect(body).not.toHaveAttribute("data-duplicate-rating");
  await expect(body).toHaveAttribute("data-grade-count", "1");
  await expect(body).toHaveAttribute("data-contact-count", "1");
});
