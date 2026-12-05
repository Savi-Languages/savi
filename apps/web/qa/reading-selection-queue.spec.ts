import { test, expect } from "@playwright/test";

test("select a phrase across words, or one character inside a token", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  await page.getByText("Choose a word or phrase", { exact: true }).click();
  await page
    .getByRole("button", { name: "Character 1: 雨", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Character 3: 止", exact: true })
    .click();
  const selected = page.getByRole("button", {
    name: "Character 1: 雨",
    exact: true,
  });
  await expect(selected).toHaveCSS("background-color", "rgb(76, 194, 255)");
  await page
    .getByRole("button", { name: "Study selected text", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "雨が止", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".reading-quote .reading-selected-word"),
  ).toHaveText(["雨", "が", "止"]);
  await page.getByText("Choose a word or phrase", { exact: true }).click();
  await page
    .getByRole("button", { name: "Character 1: 雨", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Study selected text", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "雨", exact: true }),
  ).toContainText("rain");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test(
  "failed exports are visible after reload and support individual retry, " +
    "remove and undo",
  async ({ page }) => {
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "雨 (あめ): look up", exact: true })
      .click();
    await page.getByText("Export to Anki", { exact: true }).click();
    await page
      .getByLabel("Original sentence audio on the back", { exact: true })
      .uncheck();
    await page
      .getByRole("button", { name: "Export card to Anki", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText("saved here for retry");
    await page.getByRole("button", { name: "Close 雨", exact: true }).click();
    await page
      .getByRole("button", {
        name: "1 Anki export waiting · View queue",
        exact: true,
      })
      .click();
    const queue = page.getByRole("region", {
      name: "Anki export queue",
      exact: true,
    });
    await expect(queue).toContainText("1 pending · 0 exported");
    await expect(queue).toContainText("Text only");
    await expect(
      page.getByRole("button", { name: "Retry 雨", exact: true }),
    ).toBeInViewport();
    const inset = await queue.evaluate(
      (element) =>
        element.getBoundingClientRect().left -
        element.closest("dialog")!.getBoundingClientRect().left,
    );
    expect(inset).toBeGreaterThanOrEqual(20);
    await page.getByRole("button", { name: "Remove 雨", exact: true }).click();
    await expect(queue).toContainText("0 pending · 0 exported");
    await page
      .getByRole("button", { name: "Undo removal", exact: true })
      .click();
    await expect(queue).toContainText("1 pending · 0 exported");
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", {
        name: "1 Anki export waiting · View queue",
        exact: true,
      })
      .click();
    await page.getByRole("button", { name: "Retry 雨", exact: true }).click();
    await expect(queue.getByRole("alert")).toContainText(
      "saved here for retry",
    );
    await expect(queue).toContainText("1 pending · 0 exported");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  },
);
