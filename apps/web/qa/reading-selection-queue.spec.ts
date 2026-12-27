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
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveCSS(
    "background-color",
    await selected
      .evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--coast-accent").trim(),
      )
      .then((value) => {
        const n = parseInt(value.slice(1), 16);
        return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
      }),
  );
  await page
    .getByRole("button", { name: "Study selected text", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "雨が止", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".study-entry")).toBeInViewport();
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

test("legacy queued exports stay private while study uses Soak review", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (
      /anki|:8765/.test(r.url().toLowerCase()) &&
      r.resourceType() === "fetch"
    )
      requests.push(r.url());
  });
  await page.goto("/qa/reading.html?pendingAnki");
  const book = page.getByRole("button", { name: /雨上がりの散歩/ });
  await book.click();
  await expect(page.getByText(/Anki export/)).toHaveCount(0);
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Anki/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Learn this word" }).click();
  await expect(dialog.getByText("Added to Soak review.")).toBeVisible();
  await page.goto("/qa/reading.html");
  await book.click();
  await expect(page.getByText(/Anki export/)).toHaveCount(0);
  expect(requests).toEqual([]);
});
