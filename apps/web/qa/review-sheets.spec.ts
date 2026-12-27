import { expect, test } from "@playwright/test";

test("nested episode sheets scroll and keep the composer reachable", async ({
  page,
}) => {
  await page.goto("/qa/");
  const press = async (name: string | RegExp) => {
    const button = page.getByRole("button", { name, exact: true }).first();
    if (test.info().project.use.hasTouch) await button.tap();
    else await button.click();
  };
  await press("Antihero");
  await press(/Review Antihero/);
  const start = page.getByRole("button", { name: /Review cards/ });
  await expect(
    start
      .or(page.getByRole("button", { name: "Show answer", exact: true }))
      .first(),
  ).toBeVisible();
  if (await start.isVisible()) await press(/Review cards/);
  await press("Show answer");
  const sheet = async (name: string) => {
    const dialog = page.getByRole("dialog", { name, exact: true });
    await expect(dialog).toBeVisible();
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await expect
        .poll(() =>
          dialog.evaluate((el) =>
            Math.round((100 * el.clientHeight) / innerHeight),
          ),
        )
        .toBe(70);
    }
    await expect(
      dialog.getByRole("button", { name: "Close " + name, exact: true }),
    ).toBeInViewport();
    return dialog;
  };
  await press("Card details");
  const details = await sheet("Card details");
  await press("Card display settings");
  const settings = await sheet("Card display settings");
  const last = settings.locator("input").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(
    settings.getByRole("button", { name: "Close Card display settings" }),
  ).toBeInViewport();
  const nativeBack = async () => {
    const handled = await page.evaluate(
      () =>
        !document.dispatchEvent(
          new Event("savi:native-back", { bubbles: true, cancelable: true }),
        ),
    );
    expect(handled).toBe(true);
  };
  await nativeBack();
  await expect(settings).toHaveCount(0);
  await expect(details).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Ask a follow-up" }),
  ).toBeInViewport();
  await press("Ask a follow-up");
  const chat = await sheet("Ask a follow-up");
  await press("How do I read it?");
  await expect(chat.getByRole("log")).toContainText("いちじるしい");
  const input = chat.getByRole("textbox");
  const height = () => input.evaluate((el) => el.clientHeight);
  const empty = await height();
  await input.fill("First line\nSecond line\nThird line\nFourth line");
  await expect.poll(height).toBeGreaterThan(empty);
  await expect(input).toBeInViewport();
  await expect(
    chat.getByRole("button", { name: "Ask", exact: true }),
  ).toBeInViewport();
  await input.fill("");
  await expect.poll(height).toBe(empty);
  await nativeBack();
  await expect(chat).toHaveCount(0);
  await expect(details).toBeVisible();
  await press("Close Card details");
  await press("Card details");
  await press("Ask a follow-up");
  await expect(chat.getByRole("log")).toContainText("いちじるしい");
  await press("Close Ask a follow-up");
  await press("Close Card details");
  await press("Other words I don’t know");
  await sheet("Other words");
  await press("Close Other words");
  await expect(
    page.getByRole("button", { name: "Card details" }),
  ).toBeVisible();
});

test("all words opens the same card settings and follow-up", async ({
  page,
}) => {
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();
  await button("Start review").click();
  await button("Show answer").click();
  await button("Card details").click();
  const panel = page.getByRole("dialog", { name: "Card details", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(/AI prompt & teaching preferences/)).toHaveCount(
    0,
  );
  await button("Card display settings").click();
  await expect(
    page.getByRole("checkbox", { name: "Pitch accent" }),
  ).toBeVisible();
  await button("Done").click();
  await button("Ask a follow-up").click();
  const chat = page.getByRole("dialog", {
    name: "Ask a follow-up",
    exact: true,
  });
  await expect(chat.getByRole("textbox")).toBeInViewport();
  await chat.getByRole("textbox").fill("An unfinished question");
  await button("Close Ask a follow-up").click();
  await expect(panel).toBeVisible();
  await button("Close Card details").click();
  await expect(button("Card details")).toBeVisible();
  await button("Card details").click();
  await button("Ask a follow-up").click();
  await expect(chat.getByRole("textbox")).toHaveValue("An unfinished question");
  await button("Close Ask a follow-up").click();
  await button("Close Card details").click();
});
